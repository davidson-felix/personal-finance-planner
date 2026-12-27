import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { desfazerUltima, limparDesfazerPendente, useCtrlZDesfazer } from "@/lib/desfazerProtecao";
import { definirOculto } from "@/lib/privacidade";
import type { AnotacoesLeitura, StatusAnotacao } from "@/types/domain";
import { Anotacoes, type PedidoDeFoco } from "./Anotacoes";
import { MaisAcoesAnotacoes } from "../MenuMaisAcoes";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
const { listenMock } = vi.hoisted(() => ({ listenMock: vi.fn().mockResolvedValue(() => {}) }));
const { toastSuccess, toastError } = vi.hoisted(() => ({ toastSuccess: vi.fn(), toastError: vi.fn() }));

vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: listenMock }));
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: toastError } }));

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
  listenMock.mockResolvedValue(() => {});
});

afterEach(() => {
  limparDesfazerPendente();
  vi.unstubAllGlobals();
  invokeCommandMock.mockReset();
  listenMock.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
});

function AnotacoesComCtrlZ() {
  useCtrlZDesfazer();
  return <Anotacoes />;
}

function renderComQuery(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

describe("Anotacoes — B4", () => {
  it("conta sem marca fica em Buscar e só a paga oferece voltar; ninguém anuncia 'Pago' sem marca (B4)", async () => {
    // Arrange
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "anotacoes_ler") {
        return Promise.resolve({
          ok: true,
          semArquivo: false,
          caminho: "2026-05.md",
          doc: {
            competencia: { ano: "2026", mes: "05" },
            pendentes: 1,
            itens: [
              {
                linha: 1,
                numero: 1,
                status: null,
                nome: "Luz",
                dia: 10,
                valorCentavos: 18000,
                destaque: false,
                atrasado: false,
                ambiguo: false,
              },
              {
                linha: 2,
                numero: 2,
                status: "ok",
                nome: "Internet",
                dia: 15,
                valorCentavos: null,
                destaque: false,
                atrasado: false,
                ambiguo: false,
              },
            ],
            ordemLeitura: [0, 1],
            livre: "",
          },
          outros: [],
          mesFechado: null,
          erro: null,
        });
      }
      return Promise.resolve(undefined);
    });

    // Act
    renderComQuery(<Anotacoes />);

    // Assert: sem marca → Buscar, com a ação de mover para Pagar; nunca «marcar como pago» direto
    const botaoLuz = await screen.findByRole("button", { name: "Luz: mover para Pagar" });
    expect(within(screen.getByRole("region", { name: "Buscar" })).getByText("Luz")).toBeInTheDocument();
    expect(botaoLuz.getAttribute("aria-label")).not.toContain("Pago");
    expect(screen.queryByRole("button", { name: "Luz: marcar como pago" })).toBeNull();

    // Item pago → coluna Pago, que só oferece voltar para Pagar
    expect(within(screen.getByRole("region", { name: "Pago" })).getByText("Internet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Internet: voltar para Pagar" })).toBeInTheDocument();
  });

  it("renderiza h2 para o título e entrada de nova conta no topo", async () => {
    // Arrange
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "anotacoes_ler") {
        return Promise.resolve({
          ok: true,
          semArquivo: false,
          caminho: "2026-05.md",
          doc: {
            competencia: { ano: "2026", mes: "05" },
            pendentes: 0,
            itens: [],
            ordemLeitura: [],
            livre: "",
          },
          outros: [],
          mesFechado: null,
          erro: null,
        });
      }
      return Promise.resolve("");
    });

    // Act
    renderComQuery(<Anotacoes />);

    // Assert: h2 está presente
    const titulo = await screen.findByRole("heading", { level: 2 });
    expect(titulo).toHaveTextContent("Anotações de Maio/2026");

    // Botão Adicionar presente
    expect(screen.getByRole("button", { name: "Adicionar" })).toBeInTheDocument();
  });

  describe("FormNovaConta — validação do dia", () => {
    function mockAnotacoesVazia() {
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-05.md",
            doc: {
              competencia: { ano: "2026", mes: "05" },
              pendentes: 0,
              itens: [],
              ordemLeitura: [],
              livre: "",
            },
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_adicionar_item") {
          return Promise.resolve({ ok: true, doc: null, erro: null });
        }
        return Promise.resolve("");
      });
    }

    it("dia '5a' mostra 'Dia deve ser entre 1 e 31.' e não chama o backend", async () => {
      mockAnotacoesVazia();
      renderComQuery(<Anotacoes />);
      await screen.findByRole("heading", { level: 2 });

      fireEvent.change(screen.getByPlaceholderText(/\+ conta|Nova conta/i), { target: { value: "Luz" } });
      fireEvent.change(screen.getByPlaceholderText("Dia"), { target: { value: "5a" } });
      fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));

      expect(screen.getByText("Dia deve ser entre 1 e 31.")).toBeInTheDocument();
      expect(invokeCommandMock).not.toHaveBeenCalledWith("anotacoes_adicionar_item", expect.anything());
    });

    it("dia '1.5' mostra 'Dia deve ser entre 1 e 31.' e não chama o backend", async () => {
      mockAnotacoesVazia();
      renderComQuery(<Anotacoes />);
      await screen.findByRole("heading", { level: 2 });

      fireEvent.change(screen.getByPlaceholderText(/\+ conta|Nova conta/i), { target: { value: "Água" } });
      fireEvent.change(screen.getByPlaceholderText("Dia"), { target: { value: "1.5" } });
      fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));

      expect(screen.getByText("Dia deve ser entre 1 e 31.")).toBeInTheDocument();
      expect(invokeCommandMock).not.toHaveBeenCalledWith("anotacoes_adicionar_item", expect.anything());
    });

    it("dia vazio envia dia como null", async () => {
      mockAnotacoesVazia();
      renderComQuery(<Anotacoes />);
      await screen.findByRole("heading", { level: 2 });

      fireEvent.change(screen.getByPlaceholderText(/\+ conta|Nova conta/i), { target: { value: "Gás" } });
      fireEvent.change(screen.getByPlaceholderText("Dia"), { target: { value: "" } });
      fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("anotacoes_adicionar_item", {
          nome: "Gás",
          dia: null,
          valorCentavos: null,
        });
      });
    });

    it("dias '0' e '32' são recusados e mostram mensagem de erro", async () => {
      mockAnotacoesVazia();
      renderComQuery(<Anotacoes />);
      await screen.findByRole("heading", { level: 2 });

      const inputNome = screen.getByPlaceholderText(/\+ conta|Nova conta/i);
      const inputDia = screen.getByPlaceholderText("Dia");
      const botaoAdd = screen.getByRole("button", { name: "Adicionar" });

      fireEvent.change(inputNome, { target: { value: "Internet" } });
      fireEvent.change(inputDia, { target: { value: "0" } });
      fireEvent.click(botaoAdd);
      expect(screen.getByText("Dia deve ser entre 1 e 31.")).toBeInTheDocument();
      expect(invokeCommandMock).not.toHaveBeenCalledWith("anotacoes_adicionar_item", expect.anything());

      fireEvent.change(inputDia, { target: { value: "32" } });
      fireEvent.click(botaoAdd);
      expect(screen.getByText("Dia deve ser entre 1 e 31.")).toBeInTheDocument();
      expect(invokeCommandMock).not.toHaveBeenCalledWith("anotacoes_adicionar_item", expect.anything());
    });
  });

  describe("IPC anotacoes_* — contrato com o backend", () => {
    const docFixture = {
      competencia: { ano: "2026", mes: "05" },
      pendentes: 1,
      itens: [
        {
          linha: 1,
          numero: 1,
          status: null,
          nome: "Luz",
          dia: 10,
          valorCentavos: 18000,
          destaque: false,
          atrasado: false,
          ambiguo: false,
        },
      ],
      ordemLeitura: [0],
      livre: "",
    };

    it("definir_status envia {linha, status} exatos e doc da resposta é aplicado na tela sem nova leitura", async () => {
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-05.md",
            doc: docFixture,
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_definir_status") {
          return Promise.resolve({
            ok: true,
            doc: {
              ...docFixture,
              pendentes: 0,
              itens: [{ ...docFixture.itens[0], status: "falta" }],
            },
            erro: null,
          });
        }
        return Promise.resolve("");
      });

      renderComQuery(<Anotacoes />);
      const mover = await screen.findByRole("button", { name: "Luz: mover para Pagar" });
      fireEvent.click(mover);

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("anotacoes_definir_status", {
          linha: 1,
          status: "falta",
        });
      });

      expect(await within(screen.getByRole("region", { name: "Pagar" })).findByText("Luz")).toBeInTheDocument();
      const chamadasLer = invokeCommandMock.mock.calls.filter((c) => c[0] === "anotacoes_ler");
      expect(chamadasLer).toHaveLength(1);
    });

    it("remover_item envia {linha} e Desfazer envia restaurar_texto com textoAnterior inteiro", async () => {
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-05.md",
            doc: docFixture,
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_remover_item") {
          return Promise.resolve({
            ok: true,
            doc: { ...docFixture, pendentes: 0, itens: [] },
            textoAnterior: "# 2026-05\n1. Luz 10 180,00",
            textoPosterior: "# 2026-05\n",
            erro: null,
          });
        }
        if (cmd === "anotacoes_restaurar_texto") {
          return Promise.resolve({
            ok: true,
            doc: docFixture,
            erro: null,
          });
        }
        return Promise.resolve("");
      });

      renderComQuery(<Anotacoes />);
      const btnRemover = await screen.findByRole("button", { name: "Remover Luz" });
      fireEvent.click(btnRemover);

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("anotacoes_remover_item", { linha: 1 });
      });

      const btnDesfazer = await screen.findByRole("button", { name: "Desfazer" });
      fireEvent.click(btnDesfazer);

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("anotacoes_restaurar_texto", {
          texto: "# 2026-05\n1. Luz 10 180,00",
          esperado: "# 2026-05\n",
        });
      });

      expect(await screen.findByText("Luz")).toBeInTheDocument();
    });

    it("Desfazer da remoção manda o texto esperado e avisa quando o Rust recusa", async () => {
      const docSemLuz = { ...docFixture, pendentes: 0, itens: [] };
      const textoAnterior = "# 2026-05\n1. Luz 10 180,00";
      const textoPosterior = "# 2026-05\n";

      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-05.md",
            doc: docFixture,
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_remover_item") {
          return Promise.resolve({
            ok: true,
            doc: docSemLuz,
            textoAnterior,
            textoPosterior,
            erro: null,
          });
        }
        if (cmd === "anotacoes_restaurar_texto") {
          return Promise.resolve({
            ok: false,
            erro: "as anotações mudaram depois da remoção",
          });
        }
        return Promise.resolve("");
      });

      renderComQuery(<Anotacoes />);
      const btnRemover = await screen.findByRole("button", { name: "Remover Luz" });
      fireEvent.click(btnRemover);

      const btnDesfazer = await screen.findByRole("button", { name: "Desfazer" });
      fireEvent.click(btnDesfazer);

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("anotacoes_restaurar_texto", {
          texto: textoAnterior,
          esperado: textoPosterior,
        });
      });

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith("Não deu para desfazer: as anotações mudaram depois da remoção.", expect.anything());
      });
      expect(screen.queryByRole("button", { name: "Desfazer" })).not.toBeInTheDocument();
    });

    it("a faixa de desfazer da remoção some depois de 5 s", async () => {
      const docSemLuz = { ...docFixture, pendentes: 0, itens: [] };
      const textoAnterior = "# 2026-05\n1. Luz 10 180,00";
      const textoPosterior = "# 2026-05\n";

      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-05.md",
            doc: docFixture,
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_remover_item") {
          return Promise.resolve({
            ok: true,
            doc: docSemLuz,
            textoAnterior,
            textoPosterior,
            erro: null,
          });
        }
        if (cmd === "anotacoes_restaurar_texto") {
          return Promise.resolve({
            ok: true,
            doc: docFixture,
            erro: null,
          });
        }
        return Promise.resolve("");
      });

      renderComQuery(<Anotacoes />);
      const btnRemover = await screen.findByRole("button", { name: "Remover Luz" });

      vi.useFakeTimers();
      try {
        // 1. Desfazer clicado antes dos 5 s continua funcionando
        await act(async () => {
          fireEvent.click(btnRemover);
        });
        expect(screen.getByRole("status")).toHaveTextContent('"Luz" removido das anotações.');

        act(() => {
          vi.advanceTimersByTime(2000);
        });
        const btnDesfazer = screen.getByRole("button", { name: "Desfazer" });
        await act(async () => {
          fireEvent.click(btnDesfazer);
        });
        expect(invokeCommandMock).toHaveBeenCalledWith("anotacoes_restaurar_texto", {
          texto: textoAnterior,
          esperado: textoPosterior,
        });

        // 2. Remove novamente para conferir o prazo de 5 s
        const btnRemoverDeNovo = screen.getByRole("button", { name: "Remover Luz" });
        await act(async () => {
          fireEvent.click(btnRemoverDeNovo);
        });
        expect(screen.getByRole("status")).toHaveTextContent('"Luz" removido das anotações.');

        // Aos 4.9 s ainda está
        act(() => {
          vi.advanceTimersByTime(4900);
        });
        expect(screen.getByRole("status")).toHaveTextContent('"Luz" removido das anotações.');

        // Aos 5.1 s sumiu
        act(() => {
          vi.advanceTimersByTime(200);
        });
        expect(screen.queryByRole("status")).not.toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it("anotacoes_ler com ok: false mostra 'Erro ao carregar anotações: <erro>'", async () => {
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: false,
            semArquivo: false,
            erro: "Permissão negada ao abrir pasta",
          });
        }
        return Promise.resolve("");
      });

      renderComQuery(<Anotacoes />);
      const erro = await screen.findByRole("alert");
      expect(erro).toHaveTextContent("Erro ao carregar anotações: Permissão negada ao abrir pasta");
    });

    it("operação com erro mostra 'Não salvou — <erro>'", async () => {
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-05.md",
            doc: docFixture,
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_definir_status") {
          return Promise.resolve({
            ok: false,
            erro: "Disco cheio",
            conflito: false,
          });
        }
        return Promise.resolve("");
      });

      renderComQuery(<Anotacoes />);
      const mover = await screen.findByRole("button", { name: "Luz: mover para Pagar" });
      fireEvent.click(mover);

      const alerta = await screen.findByRole("alert");
      expect(alerta).toHaveTextContent("Não salvou — Disco cheio");
      expect(toastSuccess).not.toHaveBeenCalled(); // sem gravação, sem Desfazer
    });

    it("operação com conflito: true mostra o erro sem prefixo", async () => {
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-05.md",
            doc: docFixture,
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_definir_status") {
          return Promise.resolve({
            ok: false,
            erro: "Arquivo alterado por outro aplicativo.",
            conflito: true,
          });
        }
        return Promise.resolve("");
      });

      renderComQuery(<Anotacoes />);
      const mover = await screen.findByRole("button", { name: "Luz: mover para Pagar" });
      fireEvent.click(mover);

      const alerta = await screen.findByRole("alert");
      expect(alerta).toHaveTextContent("Arquivo alterado por outro aplicativo.");
      expect(alerta.textContent).not.toContain("Não salvou —");
    });
  });
});

describe("Anotacoes — por quinzena (F6)", () => {
  const PADRAO_DINHEIRO = /R\$\s?\d|\d{1,3}(\.\d{3})*,\d{2}/;

  function item(linha: number, nome: string, dia: number | null, status: "ok" | "parcial" | "falta" | null, extra = {}) {
    return {
      linha,
      numero: linha,
      status,
      nome,
      dia,
      valorCentavos: linha * 10_000,
      destaque: false,
      atrasado: false,
      ambiguo: false,
      ...extra,
    };
  }

  const ITENS = [
    item(1, "Diarista", 5, "ok"),
    item(2, "Curso", 10, null),
    item(3, "Presente", 12, "parcial"),
    item(4, "Revisão", 20, "falta"),
    item(5, "Dentista", 28, null),
    item(6, "Gás", null, null, { ambiguo: true }),
  ];

  function cenario() {
    invokeCommandMock.mockImplementation((cmd: string, args?: { linha: number; status: string | null }) => {
      if (cmd === "anotacoes_ler") {
        return Promise.resolve({
          ok: true,
          semArquivo: false,
          caminho: "2026-10.md",
          doc: {
            competencia: { ano: 2026, mes: "10" },
            pendentes: 5,
            itens: ITENS,
            ordemLeitura: [1, 3, 4, 5, 2, 0],
            livre: "Renovar a CNH",
          },
          outros: [],
          mesFechado: null,
          erro: null,
        });
      }
      if (cmd === "anotacoes_definir_status") {
        return Promise.resolve({ ok: true, doc: null, erro: null, linha: args?.linha });
      }
      if (cmd === "anotacoes_versoes") {
        return Promise.resolve({ ok: true, competencia: null, versoes: [{ caminho: "C:/v1.md", nome: "Versão de 20/10" }] });
      }
      return Promise.resolve("");
    });
  }

  afterEach(() => {
    act(() => definirOculto(false));
  });


  it("não mostra o lembrete fixo solto na tela", async () => {
    cenario();
    renderComQuery(<Anotacoes />);
    await screen.findByRole("button", { name: /^Dentista:/ });
    const lembrete = document.getElementById("lembrete-permanente");
    expect(lembrete).toBeNull();
  });

  it("separa em Buscar, Pagar e Pago na ordem de leitura, com a conta ambígua em Buscar como «Conferir»", async () => {
    cenario();
    renderComQuery(<Anotacoes />);
    await screen.findByRole("region", { name: "Buscar" });
    const nomesDe = (coluna: string) =>
      within(screen.getByRole("region", { name: coluna }))
        .getAllByText(/^(Diarista|Curso|Presente|Revisão|Dentista|Gás)$/)
        .map((n) => n.textContent);
    expect(nomesDe("Buscar")).toEqual(["Curso", "Dentista", "Gás"]);
    expect(nomesDe("Pagar")).toEqual(["Revisão", "Presente"]);
    expect(nomesDe("Pago")).toEqual(["Diarista"]);
    expect(within(screen.getByRole("region", { name: "Buscar" })).getByText("Conferir")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /quinzena/i })).toBeNull();
  });

  it("↓ anda de um cartão ao seguinte, na ordem das colunas, pousando na primeira ação de cada um", async () => {
    cenario();
    renderComQuery(<Anotacoes />);
    const dentista = await screen.findByRole("button", { name: "Dentista: mover para Pagar" });
    dentista.focus();
    fireEvent.keyDown(dentista, { key: "ArrowDown" });
    expect(screen.getByRole("button", { name: "Remover Gás" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(screen.getByRole("button", { name: "Revisão: marcar como pago" })).toHaveFocus();
  });

  it("cada botão grava o movimento da tabela: Buscar→Pagar falta, Pagar→Pago ok, parcial liga e desliga, voltar", async () => {
    cenario();
    renderComQuery(<Anotacoes />);
    const movimentos: [string, string, string | null][] = [
      ["Curso: mover para Pagar", "Curso", "falta"],
      ["Revisão: marcar como pago", "Revisão", "ok"],
      ["Presente: parcial", "Presente", "falta"], // já está parcial: desligar volta a falta
      ["Diarista: voltar para Pagar", "Diarista", "falta"],
      ["Revisão: voltar para Buscar", "Revisão", null],
    ];
    for (const [botao, nome, status] of movimentos) {
      fireEvent.click(await screen.findByRole("button", { name: botao }));
      const linha = ITENS.find((i) => i.nome === nome)!.linha;
      await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("anotacoes_definir_status", { linha, status }));
      // espera a gravação acabar: o mesmo cartão (Revisão) é clicado de novo e a guarda ignora clique em voo
      await waitFor(() => expect(document.querySelector('[data-linha-anotacao] [aria-disabled="true"]')).toBeNull());
    }
  });

  it("pedido do ⋯ abre o texto livre e foca o campo", async () => {
    cenario();
    renderComQuery(<Anotacoes pedidoDeFoco={{ alvo: "texto-livre", seq: 1 }} />);
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Não esquecer" })).toHaveFocus());
  });

  it("pedido do ⋯ abre as versões e mostra o diálogo", async () => {
    cenario();
    renderComQuery(<Anotacoes pedidoDeFoco={{ alvo: "versoes", seq: 1 }} />);
    expect(await screen.findByRole("dialog", { name: "Versões e histórico" })).toBeInTheDocument();
    expect(await screen.findByText("Versão de 20/10")).toBeInTheDocument();
  });

  it("o herói soma o anotado, diz quantas faltam e a privacidade esconde todo valor", async () => {
    cenario();
    const { container } = renderComQuery(<Anotacoes />);
    expect(await screen.findByRole("heading", { level: 2 })).toHaveTextContent("Anotações de Outubro/2026");
    expect(screen.getByLabelText("Anotado no mês")).toHaveTextContent(/2\.100,00/);
    expect(screen.getByText("5 pendentes")).toBeInTheDocument();
    expect(container.textContent).toMatch(PADRAO_DINHEIRO);
    act(() => definirOculto(true));
    expect(container.textContent).not.toMatch(PADRAO_DINHEIRO);
  });
});

describe("Anotacoes — mover entre colunas (L7)", () => {
  type Marca = "ok" | "parcial" | "falta" | null;
  let marcas: Record<number, Marca>;
  let seguraGravacao: Promise<void> | null;

  const doc = () => ({
    competencia: { ano: 2026, mes: "10" },
    pendentes: 2,
    itens: [
      { linha: 1, numero: 1, status: marcas[1], nome: "Luz", dia: 10, valorCentavos: 18_000, destaque: false, atrasado: false, ambiguo: false },
      { linha: 2, numero: 2, status: marcas[2], nome: "Água", dia: 12, valorCentavos: null, destaque: false, atrasado: false, ambiguo: false },
    ],
    ordemLeitura: [0, 1],
    livre: "",
  });

  function cenario() {
    marcas = { 1: null, 2: null };
    seguraGravacao = null;
    invokeCommandMock.mockImplementation(async (cmd: string, args?: { linha: number; status: Marca }) => {
      if (cmd === "anotacoes_ler") {
        return { ok: true, semArquivo: false, caminho: "2026-10.md", doc: doc(), outros: [], mesFechado: null, erro: null };
      }
      if (cmd === "anotacoes_definir_status") {
        if (seguraGravacao) await seguraGravacao;
        marcas[args!.linha] = args!.status;
        return { ok: true, doc: doc(), erro: null };
      }
      return "";
    });
  }

  const chamadasGravar = () => invokeCommandMock.mock.calls.filter((c) => c[0] === "anotacoes_definir_status");
  const regiao = (nome: string) => within(screen.getByRole("region", { name: nome }));
  /** O toast de gravação (com a ação Desfazer) mais recente. */
  const ultimoToast = () => {
    const chamada = toastSuccess.mock.calls[toastSuccess.mock.calls.length - 1];
    return { mensagem: chamada[0] as string, opcoes: chamada[1] as { duration: number; action: { label: string; onClick: () => Promise<void> } } };
  };

  it("mover grava, avisa por 5 s com Desfazer e o Desfazer devolve a marca de antes", async () => {
    cenario();
    renderComQuery(<Anotacoes />);
    fireEvent.click(await screen.findByRole("button", { name: "Luz: mover para Pagar" }));
    await waitFor(() => expect(regiao("Pagar").getByText("Luz")).toBeInTheDocument());

    const { mensagem, opcoes } = ultimoToast();
    expect(mensagem).toBe('"Luz" foi para Pagar.');
    expect(opcoes.duration).toBe(5000);
    expect(opcoes.action.label).toBe("Desfazer");

    await act(async () => opcoes.action.onClick());
    expect(chamadasGravar()[chamadasGravar().length - 1]).toEqual(["anotacoes_definir_status", { linha: 1, status: null }]);
    await waitFor(() => expect(regiao("Buscar").getByText("Luz")).toBeInTheDocument());
  });

  it("Desfazer não grava e avisa quando a conta mudou de novo dentro dos 5 s", async () => {
    cenario();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <Anotacoes />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Luz: mover para Pagar" }));
    await waitFor(() => expect(regiao("Pagar").getByText("Luz")).toBeInTheDocument());
    const primeiro = ultimoToast();

    // A conta mudou no cache (ex.: atualização externa) enquanto o toast de Luz ainda é o pendente
    act(() => {
      queryClient.setQueryData<AnotacoesLeitura>(["anotacoes"], (velho) => {
        if (!velho?.doc) return velho;
        return {
          ...velho,
          doc: {
            ...velho.doc,
            itens: velho.doc.itens.map((it) => (it.linha === 1 ? { ...it, status: "ok" } : it)),
          },
        };
      });
    });
    const gravacoesAntes = chamadasGravar().length;

    await act(async () => primeiro.opcoes.action.onClick());
    expect(chamadasGravar()).toHaveLength(gravacoesAntes);
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("Luz"), expect.anything());
  });

  it("o foco acompanha o cartão: depois de mover, a primeira ação dele na coluna nova está focada", async () => {
    cenario();
    const user = userEvent.setup();
    renderComQuery(<Anotacoes />);
    await user.click(await screen.findByRole("button", { name: "Luz: mover para Pagar" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Luz: marcar como pago" })).toHaveFocus());

    await user.click(screen.getByRole("button", { name: "Luz: marcar como pago" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Luz: voltar para Pagar" })).toHaveFocus());
  });

  it("o leitor de tela ouve onde a conta foi parar, numa região educada sem role de status", async () => {
    cenario();
    renderComQuery(<Anotacoes />);
    fireEvent.click(await screen.findByRole("button", { name: "Luz: mover para Pagar" }));
    await waitFor(() => expect(regiao("Pagar").getByText("Luz")).toBeInTheDocument());
    const anuncio = document.querySelector<HTMLElement>('.sr-only[aria-live="polite"]');
    expect(anuncio).not.toBeNull();
    expect(anuncio).not.toHaveAttribute("role");
    expect(anuncio).toHaveTextContent("Luz: agora em Pagar.");
  });

  it("Enter duplo grava uma vez só", async () => {
    cenario();
    let liberar!: () => void;
    seguraGravacao = new Promise<void>((r) => {
      liberar = r;
    });
    renderComQuery(<Anotacoes />);
    const botao = await screen.findByRole("button", { name: "Luz: mover para Pagar" });
    fireEvent.click(botao);
    fireEvent.click(botao);
    await waitFor(() => expect(chamadasGravar()).toHaveLength(1));
    liberar();
    await waitFor(() => expect(regiao("Pagar").getByText("Luz")).toBeInTheDocument());
    expect(chamadasGravar()).toHaveLength(1);
  });

  it("dois cliques no mesmo instante, antes de a tela repintar, gravam uma vez só (guarda síncrona)", async () => {
    cenario();
    renderComQuery(<Anotacoes />);
    const botao = await screen.findByRole("button", { name: "Luz: mover para Pagar" });
    // Dentro de um único `act` o `aria-disabled` ainda não chegou ao botão: só a guarda do `useRef` segura o segundo clique.
    await act(async () => {
      botao.click();
      botao.click();
    });
    await waitFor(() => expect(regiao("Pagar").getByText("Luz")).toBeInTheDocument());
    expect(chamadasGravar()).toHaveLength(1);
  });

  it("Remover duas vezes antes da resposta remove uma conta só (o Rust apaga por número de linha)", async () => {
    cenario();
    renderComQuery(<Anotacoes />);
    const botao = await screen.findByRole("button", { name: "Remover Luz" });
    await act(async () => {
      botao.click();
      botao.click();
    });
    await waitFor(() => expect(invokeCommandMock.mock.calls.filter((c) => c[0] === "anotacoes_remover_item")).toHaveLength(1));
    expect(invokeCommandMock.mock.calls.filter((c) => c[0] === "anotacoes_remover_item")).toHaveLength(1);
  });

  it("dentro do <StrictMode> um clique grava uma vez e avisa uma vez", async () => {
    cenario();
    renderComQuery(
      <StrictMode>
        <Anotacoes />
      </StrictMode>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Luz: mover para Pagar" }));
    await waitFor(() => expect(regiao("Pagar").getByText("Luz")).toBeInTheDocument());
    expect(chamadasGravar()).toHaveLength(1);
    expect(toastSuccess.mock.calls.filter((c) => c[0] === '"Luz" foi para Pagar.')).toHaveLength(1);
  });

  it("gravação que falha por exceção avisa o motivo e não oferece Desfazer", async () => {
    cenario();
    renderComQuery(<Anotacoes />);
    const botao = await screen.findByRole("button", { name: "Luz: mover para Pagar" });
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "anotacoes_definir_status") throw new Error("sem conexão com o Rust");
      return "";
    });
    fireEvent.click(botao);
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(expect.stringContaining("Luz"), expect.anything()));
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(regiao("Buscar").getByText("Luz")).toBeInTheDocument();
  });

  it("Enter duplo em Nova conta adiciona uma vez só", async () => {
    cenario();
    renderComQuery(<Anotacoes />);
    const campo = await screen.findByPlaceholderText(/\+ conta|Nova conta/i);
    fireEvent.change(campo, { target: { value: "Internet" } });

    await act(async () => {
      fireEvent.keyDown(campo, { key: "Enter" });
      fireEvent.keyDown(campo, { key: "Enter" });
    });

    const chamadasAdd = invokeCommandMock.mock.calls.filter((c) => c[0] === "anotacoes_adicionar_item");
    expect(chamadasAdd).toHaveLength(1);
  });

  it("exceção ao ler as anotações mostra frase simples, sem «Error:»", async () => {
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "anotacoes_ler") {
        return Promise.reject(new Error("database is locked"));
      }
      return Promise.resolve("");
    });
    renderComQuery(<Anotacoes />);
    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("O banco está ocupado. Tente de novo em alguns segundos.");
    expect(alerta.textContent).not.toContain("Error:");
  });

  it("Ctrl+Z desfaz o último movimento de cartão dentro de 5 s", async () => {
    cenario();
    const user = userEvent.setup();
    renderComQuery(<AnotacoesComCtrlZ />);
    await user.click(await screen.findByRole("button", { name: "Luz: mover para Pagar" }));
    await waitFor(() => expect(regiao("Pagar").getByText("Luz")).toBeInTheDocument());
    expect(chamadasGravar()).toHaveLength(1);

    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(chamadasGravar()).toHaveLength(2));
    expect(chamadasGravar()[1]).toEqual(["anotacoes_definir_status", { linha: 1, status: null }]);
  });

  it("Ctrl+Z desfaz a remoção", async () => {
    const docRemoverFixture = {
      competencia: { ano: "2026", mes: "05" },
      pendentes: 1,
      itens: [
        {
          linha: 1,
          numero: 1,
          status: null,
          nome: "Luz",
          dia: 10,
          valorCentavos: 18000,
          destaque: false,
          atrasado: false,
          ambiguo: false,
        },
      ],
      ordemLeitura: [0],
      livre: "",
    };
    const docSemLuz = { ...docRemoverFixture, pendentes: 0, itens: [] };
    const textoAnterior = "# 2026-05\n1. Luz 10 180,00";
    const textoPosterior = "# 2026-05\n";

    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "anotacoes_ler") {
        return Promise.resolve({
          ok: true,
          semArquivo: false,
          caminho: "2026-05.md",
          doc: docRemoverFixture,
          outros: [],
          mesFechado: null,
          erro: null,
        });
      }
      if (cmd === "anotacoes_remover_item") {
        return Promise.resolve({
          ok: true,
          doc: docSemLuz,
          textoAnterior,
          textoPosterior,
          erro: null,
        });
      }
      if (cmd === "anotacoes_restaurar_texto") {
        return Promise.resolve({
          ok: true,
          doc: docRemoverFixture,
          erro: null,
        });
      }
      return Promise.resolve("");
    });

    const user = userEvent.setup();
    renderComQuery(<AnotacoesComCtrlZ />);
    const btnRemover = await screen.findByRole("button", { name: "Remover Luz" });
    await user.click(btnRemover);

    await screen.findByRole("status");
    (document.activeElement as HTMLElement)?.blur();
    await user.keyboard("{Control>}z{/Control}");

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("anotacoes_restaurar_texto", {
        texto: textoAnterior,
        esperado: textoPosterior,
      });
    });
  });

  it("Dispensar a faixa de remoção não deixa o foco no body", async () => {
    const docRemoverFixture = {
      competencia: { ano: "2026", mes: "05" },
      pendentes: 1,
      itens: [
        {
          linha: 1,
          numero: 1,
          status: null,
          nome: "Luz",
          dia: 10,
          valorCentavos: 18000,
          destaque: false,
          atrasado: false,
          ambiguo: false,
        },
      ],
      ordemLeitura: [0],
      livre: "",
    };
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "anotacoes_ler") {
        return Promise.resolve({
          ok: true,
          semArquivo: false,
          caminho: "2026-05.md",
          doc: docRemoverFixture,
          outros: [],
          mesFechado: null,
          erro: null,
        });
      }
      if (cmd === "anotacoes_remover_item") {
        return Promise.resolve({
          ok: true,
          doc: { ...docRemoverFixture, pendentes: 0, itens: [] },
          textoAnterior: "# 2026-05\n1. Luz 10 180,00",
          textoPosterior: "# 2026-05\n",
          erro: null,
        });
      }
      return Promise.resolve("");
    });

    const user = userEvent.setup();
    renderComQuery(<AnotacoesComCtrlZ />);
    await user.click(await screen.findByRole("button", { name: "Remover Luz" }));

    const dispensar = await screen.findByRole("button", { name: "Dispensar aviso" });
    await user.click(dispensar);

    expect(document.activeElement).not.toBe(document.body);
    expect(document.getElementById("anotacoes-novo-nome")).toHaveFocus();
  });

  it("remover mostra só a faixa, sem toast com Desfazer", async () => {
    const docRemoverFixture = {
      competencia: { ano: "2026", mes: "05" },
      pendentes: 1,
      itens: [
        {
          linha: 1,
          numero: 1,
          status: null,
          nome: "Luz",
          dia: 10,
          valorCentavos: 18000,
          destaque: false,
          atrasado: false,
          ambiguo: false,
        },
      ],
      ordemLeitura: [0],
      livre: "",
    };
    const docSemLuz = { ...docRemoverFixture, pendentes: 0, itens: [] };
    const textoAnterior = "# 2026-05\n1. Luz 10 180,00";
    const textoPosterior = "# 2026-05\n";

    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "anotacoes_ler") {
        return Promise.resolve({
          ok: true,
          semArquivo: false,
          caminho: "2026-05.md",
          doc: docRemoverFixture,
          outros: [],
          mesFechado: null,
          erro: null,
        });
      }
      if (cmd === "anotacoes_remover_item") {
        return Promise.resolve({
          ok: true,
          doc: docSemLuz,
          textoAnterior,
          textoPosterior,
          erro: null,
        });
      }
      return Promise.resolve("");
    });

    const user = userEvent.setup();
    renderComQuery(<AnotacoesComCtrlZ />);
    const btnRemover = await screen.findByRole("button", { name: "Remover Luz" });
    await user.click(btnRemover);

    const faixa = await screen.findByRole("status");
    expect(faixa).toHaveTextContent('"Luz" removido das anotações.');
    expect(toastSuccess).not.toHaveBeenCalledWith(expect.stringContaining("removido"), expect.anything());
  });

  it("Desfazer da faixa restaura a remoção mesmo depois de mover outro cartão", async () => {
    let docAtual = {
      competencia: { ano: 2026, mes: "10" },
      pendentes: 2,
      itens: [
        { linha: 1, numero: 1, status: null as any, nome: "Luz", dia: 10, valorCentavos: 18000, destaque: false, atrasado: false, ambiguo: false },
        { linha: 2, numero: 2, status: null as any, nome: "Água", dia: 12, valorCentavos: null, destaque: false, atrasado: false, ambiguo: false },
      ],
      ordemLeitura: [0, 1],
      livre: "",
    };
    const textoAnterior = "# 2026-10\n1. Luz 10 180,00\n2. Água 12";
    const textoPosterior = "# 2026-10\n2. Água 12";

    invokeCommandMock.mockImplementation((cmd: string, args?: unknown) => {
      if (cmd === "anotacoes_ler") {
        return Promise.resolve({
          ok: true,
          semArquivo: false,
          caminho: "2026-10.md",
          doc: docAtual,
          outros: [],
          mesFechado: null,
          erro: null,
        });
      }
      if (cmd === "anotacoes_remover_item") {
        docAtual = {
          ...docAtual,
          pendentes: 1,
          itens: [docAtual.itens[1]],
          ordemLeitura: [0],
        };
        return Promise.resolve({
          ok: true,
          doc: docAtual,
          textoAnterior,
          textoPosterior,
          erro: null,
        });
      }
      if (cmd === "anotacoes_definir_status") {
        const { linha, status } = args as { linha: number; status: string | null };
        docAtual = {
          ...docAtual,
          itens: docAtual.itens.map((it) => (it.linha === linha ? { ...it, status: status as any } : it)),
        };
        return Promise.resolve({
          ok: true,
          doc: docAtual,
          erro: null,
        });
      }
      if (cmd === "anotacoes_restaurar_texto") {
        return Promise.resolve({
          ok: true,
          doc: docAtual,
          erro: null,
        });
      }
      return Promise.resolve("");
    });

    const user = userEvent.setup();
    renderComQuery(<AnotacoesComCtrlZ />);

    const btnRemoverLuz = await screen.findByRole("button", { name: "Remover Luz" });
    await user.click(btnRemoverLuz);

    await screen.findByRole("status");

    const btnMoverAgua = await screen.findByRole("button", { name: "Água: mover para Pagar" });
    await user.click(btnMoverAgua);

    const chamadasStatusAntes = invokeCommandMock.mock.calls.filter((c) => c[0] === "anotacoes_definir_status");
    expect(chamadasStatusAntes).toHaveLength(1);

    const btnDesfazerFaixa = screen.getByRole("button", { name: "Desfazer" });
    await user.click(btnDesfazerFaixa);

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("anotacoes_restaurar_texto", {
        texto: textoAnterior,
        esperado: textoPosterior,
      });
    });

    const chamadasStatusDepois = invokeCommandMock.mock.calls.filter((c) => c[0] === "anotacoes_definir_status");
    expect(chamadasStatusDepois).toHaveLength(1);
  });

  it("trocar de mês limpa o Desfazer da remoção pendente", async () => {
    const docRemoverFixture = {
      competencia: { ano: "2026", mes: "05" },
      pendentes: 1,
      itens: [
        {
          linha: 1,
          numero: 1,
          status: null as StatusAnotacao | null,
          nome: "Luz",
          dia: 10,
          valorCentavos: 18000,
          destaque: false,
          atrasado: false,
          ambiguo: false,
        },
      ],
      ordemLeitura: [0],
      livre: "",
    };
    const docSemLuz = { ...docRemoverFixture, pendentes: 0, itens: [] };
    const textoAnterior = "# 2026-05\n1. Luz 10 180,00";
    const textoPosterior = "# 2026-05\n";

    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "anotacoes_ler") {
        return Promise.resolve({
          ok: true,
          semArquivo: false,
          caminho: "2026-05.md",
          doc: docRemoverFixture,
          outros: [],
          mesFechado: null,
          erro: null,
        });
      }
      if (cmd === "anotacoes_meses") {
        return Promise.resolve({
          vivo: { ano: 2026, mes: "05" },
          fechados: [],
        });
      }
      if (cmd === "anotacoes_remover_item") {
        return Promise.resolve({
          ok: true,
          doc: docSemLuz,
          textoAnterior,
          textoPosterior,
          erro: null,
        });
      }
      if (cmd === "anotacoes_restaurar_texto") {
        return Promise.resolve({
          ok: true,
          doc: docRemoverFixture,
          erro: null,
        });
      }
      return Promise.resolve("");
    });

    const user = userEvent.setup();
    renderComQuery(<AnotacoesComCtrlZ />);

    const btnRemover = await screen.findByRole("button", { name: "Remover Luz" });
    await user.click(btnRemover);

    await screen.findByRole("status");

    const btnProximo = await screen.findByRole("button", { name: "Próximo mês" });
    await user.click(btnProximo);

    await waitFor(() => {
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
    });

    await act(async () => {
      desfazerUltima();
    });

    expect(invokeCommandMock).not.toHaveBeenCalledWith("anotacoes_restaurar_texto", expect.anything());
  });

  it("sair do Extrato com a remoção pendente não deixa Ctrl+Z restaurar", async () => {
    const docRemoverFixture = {
      competencia: { ano: "2026", mes: "05" },
      pendentes: 1,
      itens: [
        {
          linha: 1,
          numero: 1,
          status: null as StatusAnotacao | null,
          nome: "Luz",
          dia: 10,
          valorCentavos: 18000,
          destaque: false,
          atrasado: false,
          ambiguo: false,
        },
      ],
      ordemLeitura: [0],
      livre: "",
    };
    const docSemLuz = { ...docRemoverFixture, pendentes: 0, itens: [] };
    const textoAnterior = "# 2026-05\n1. Luz 10 180,00";
    const textoPosterior = "# 2026-05\n";

    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "anotacoes_ler") {
        return Promise.resolve({
          ok: true,
          semArquivo: false,
          caminho: "2026-05.md",
          doc: docRemoverFixture,
          outros: [],
          mesFechado: null,
          erro: null,
        });
      }
      if (cmd === "anotacoes_remover_item") {
        return Promise.resolve({
          ok: true,
          doc: docSemLuz,
          textoAnterior,
          textoPosterior,
          erro: null,
        });
      }
      if (cmd === "anotacoes_restaurar_texto") {
        return Promise.resolve({
          ok: true,
          doc: docRemoverFixture,
          erro: null,
        });
      }
      return Promise.resolve("");
    });

    const user = userEvent.setup();
    const { unmount } = renderComQuery(<AnotacoesComCtrlZ />);

    const btnRemover = await screen.findByRole("button", { name: "Remover Luz" });
    await user.click(btnRemover);

    await screen.findByRole("status");

    unmount();

    await act(async () => {
      desfazerUltima();
    });

    expect(invokeCommandMock).not.toHaveBeenCalledWith("anotacoes_restaurar_texto", expect.anything());
  });

  describe("Item 6 — Anotações estilo 1 (quadro limpo)", () => {
    const docFixtureItem6 = {
      competencia: { ano: 2026, mes: "11" },
      pendentes: 4,
      itens: [
        {
          linha: 1,
          numero: 1,
          status: null,
          nome: "Gás",
          dia: 5,
          valorCentavos: null,
          destaque: false,
          atrasado: false,
          ambiguo: false,
        },
        {
          linha: 2,
          numero: 2,
          status: null,
          nome: "IPTU",
          dia: 10,
          valorCentavos: null,
          destaque: false,
          atrasado: false,
          ambiguo: false,
        },
        {
          linha: 3,
          numero: 3,
          status: "falta",
          nome: "Luz",
          dia: 15,
          valorCentavos: 23000,
          destaque: false,
          atrasado: false,
          ambiguo: false,
        },
        {
          linha: 4,
          numero: 4,
          status: "falta",
          nome: "Aluguel",
          dia: 20,
          valorCentavos: 100000,
          destaque: false,
          atrasado: false,
          ambiguo: false,
        },
        {
          linha: 5,
          numero: 5,
          status: "ok",
          nome: "Internet",
          dia: 25,
          valorCentavos: 12000,
          destaque: false,
          atrasado: false,
          ambiguo: false,
        },
      ],
      ordemLeitura: [0, 1, 2, 3, 4],
      livre: "Comprar lâmpada",
    };

    it("Anotações mostra cabeçalho numa linha com calendário, total e pendentes", async () => {
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-11.txt",
            doc: docFixtureItem6,
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_meses") {
          return Promise.resolve({ vivo: { ano: 2026, mes: "11" }, fechados: [] });
        }
        return Promise.resolve("");
      });

      renderComQuery(<Anotacoes />);
      // Calendário único em cápsula
      const capsula = await screen.findByRole("button", { name: /nov 2026/i });
      expect(capsula).toBeInTheDocument();

      // Total anotado (mono, grande)
      const total = screen.getByLabelText("Anotado no mês");
      expect(total).toBeInTheDocument();
      expect(total).toHaveTextContent("1.350"); // 230 + 1000 + 120

      // Pendentes em âmbar
      const pendentes = screen.getByText("4 pendentes");
      expect(pendentes).toBeInTheDocument();
      expect(pendentes).toHaveClass("text-warning");

      // Estão na mesma linha de cabeçalho
      const cabecalho = screen.getByTestId("cabecalho-anotacoes");
      expect(cabecalho).toContainElement(capsula);
      expect(cabecalho).toContainElement(total);
      expect(cabecalho).toContainElement(pendentes);
    });

    it("campo nova conta está no topo de Buscar", async () => {
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-11.txt",
            doc: docFixtureItem6,
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_meses") {
          return Promise.resolve({ vivo: { ano: 2026, mes: "11" }, fechados: [] });
        }
        return Promise.resolve("");
      });

      renderComQuery(<Anotacoes />);
      const colunaBuscar = await screen.findByRole("region", { name: /buscar/i });
      const campoNovaConta = within(colunaBuscar).getByPlaceholderText(/\+ conta|Nova conta/i);
      expect(campoNovaConta).toBeInTheDocument();

      // Está antes dos cartões de contas em Buscar
      const cartaoGas = within(colunaBuscar).getByText("Gás");
      expect(campoNovaConta.compareDocumentPosition(cartaoGas) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("Não esquecer e Versões estão no menu ⋯ e não soltos na tela", async () => {
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-11.txt",
            doc: docFixtureItem6,
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_meses") {
          return Promise.resolve({ vivo: { ano: 2026, mes: "11" }, fechados: [] });
        }
        if (cmd === "anotacoes_versoes") {
          return Promise.resolve({ versoes: [] });
        }
        return Promise.resolve("");
      });

      function TelaComMenu() {
        const [pedido, setPedido] = useState<PedidoDeFoco | null>(null);
        return (
          <div>
            <MaisAcoesAnotacoes onMostrar={(alvo) => setPedido({ alvo, seq: Date.now() })} />
            <Anotacoes pedidoDeFoco={pedido} />
          </div>
        );
      }

      const user = userEvent.setup();
      renderComQuery(<TelaComMenu />);
      await screen.findByRole("region", { name: /buscar/i });

      // Não soltos na tela
      expect(screen.queryByRole("textbox", { name: /não esquecer/i })).toBeNull();
      expect(screen.queryByRole("button", { name: /não esquecer/i })).toBeNull();
      expect(screen.queryByText("Versões e histórico")).toBeNull();

      // Estão no menu ⋯
      const botaoMais = screen.getByRole("button", { name: "Mais ações" });
      await user.click(botaoMais);

      const itemLivre = await screen.findByRole("menuitem", { name: /não esquecer/i });
      const itemVersoes = screen.getByRole("menuitem", { name: /versões/i });
      expect(itemLivre).toBeInTheDocument();
      expect(itemVersoes).toBeInTheDocument();

      // Clicar em Não esquecer abre o diálogo com o campo
      await user.click(itemLivre);
      expect(await screen.findByRole("dialog", { name: /não esquecer/i })).toBeInTheDocument();
      expect(screen.getByDisplayValue("Comprar lâmpada")).toBeInTheDocument();
    });

    it("não existe Criar mês", async () => {
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-11.txt",
            doc: docFixtureItem6,
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_meses") {
          return Promise.resolve({ vivo: { ano: 2026, mes: "11" }, fechados: [] });
        }
        return Promise.resolve("");
      });

      renderComQuery(<Anotacoes />);
      await screen.findByRole("region", { name: /buscar/i });
      expect(screen.queryByRole("button", { name: /criar/i })).toBeNull();
    });

    it("mês passado é editável", async () => {
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-05.txt",
            doc: { ...docFixtureItem6, competencia: { ano: 2026, mes: "05" } },
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_meses") {
          return Promise.resolve({ vivo: { ano: 2026, mes: "11" }, fechados: [{ ano: 2026, mes: "05" }] });
        }
        if (cmd === "anotacoes_definir_status") {
          return Promise.resolve({
            ok: true,
            doc: {
              ...docFixtureItem6,
              competencia: { ano: 2026, mes: "05" },
              itens: [{ ...docFixtureItem6.itens[0], status: "falta" }],
            },
            erro: null,
          });
        }
        return Promise.resolve("");
      });

      const user = userEvent.setup();
      renderComQuery(<Anotacoes />);
      await screen.findByRole("region", { name: /buscar/i });

      // Não há aviso de "Mês fechado · só leitura"
      expect(screen.queryByText(/mês fechado|só leitura/i)).toBeNull();

      // Mover conta em mês passado funciona e não está desabilitado
      const botaoMover = screen.getByRole("button", { name: "Gás: mover para Pagar" });
      expect(botaoMover).not.toHaveAttribute("aria-disabled", "true");
      await user.click(botaoMover);

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith(
          "anotacoes_definir_status",
          expect.objectContaining({ linha: 1, status: "falta" }),
        );
      });
    });
  });

  describe("Regressões de salvamento livre, virada de dia, atalhos e erro em versões", () => {
    it("CampoLivre não marca 'Salvo ✓' quando anotacoes_definir_livre retorna ok: false e exibe erro em role='alert'", async () => {
      vi.useFakeTimers();
      try {
        invokeCommandMock.mockImplementation((cmd: string) => {
          if (cmd === "anotacoes_ler") {
            return Promise.resolve({
              ok: true,
              semArquivo: false,
              caminho: "2026-10.md",
              doc: {
                competencia: { ano: 2026, mes: "10" },
                pendentes: 0,
                itens: [],
                ordemLeitura: [],
                livre: "Texto inicial",
              },
              outros: [],
              mesFechado: null,
              erro: null,
            });
          }
          if (cmd === "anotacoes_definir_livre") {
            return Promise.resolve({ ok: false, doc: null, erro: "Disco cheio" });
          }
          return Promise.resolve("");
        });

        renderComQuery(<Anotacoes pedidoDeFoco={{ alvo: "texto-livre", seq: 1 }} />);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(50);
        });

        const campo = screen.getByRole("textbox", { name: "Não esquecer" });
        fireEvent.change(campo, { target: { value: "Novo lembrete" } });

        await act(async () => {
          await vi.advanceTimersByTimeAsync(700);
        });

        expect(invokeCommandMock).toHaveBeenCalledWith("anotacoes_definir_livre", { texto: "Novo lembrete" });
        expect(screen.queryByText("Salvo ✓")).not.toBeInTheDocument();
        expect(screen.getByRole("alert")).toHaveTextContent("Não salvou — Disco cheio");
      } finally {
        vi.useRealTimers();
      }
    });

    it("CampoLivre não marca 'Salvo ✓' em erro IPC e exibe alerta na tela após fechar o diálogo", async () => {
      vi.useFakeTimers();
      try {
        invokeCommandMock.mockImplementation((cmd: string) => {
          if (cmd === "anotacoes_ler") {
            return Promise.resolve({
              ok: true,
              semArquivo: false,
              caminho: "2026-10.md",
              doc: {
                competencia: { ano: 2026, mes: "10" },
                pendentes: 0,
                itens: [],
                ordemLeitura: [],
                livre: "Texto inicial",
              },
              outros: [],
              mesFechado: null,
              erro: null,
            });
          }
          if (cmd === "anotacoes_definir_livre") {
            return Promise.reject(new Error("sem permissão"));
          }
          return Promise.resolve("");
        });

        renderComQuery(<Anotacoes pedidoDeFoco={{ alvo: "texto-livre", seq: 1 }} />);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(50);
        });

        const campo = screen.getByRole("textbox", { name: "Não esquecer" });
        fireEvent.change(campo, { target: { value: "Outro texto" } });

        await act(async () => {
          await vi.advanceTimersByTimeAsync(700);
        });

        expect(screen.queryByText("Salvo ✓")).not.toBeInTheDocument();
        expect(screen.getByRole("alert")).toHaveTextContent("Não salvou — sem permissão");

        fireEvent.click(screen.getByRole("button", { name: "Fechar janela" }));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(50);
        });
        expect(screen.getByRole("alert")).toHaveTextContent("Não salvou — sem permissão");
      } finally {
        vi.useRealTimers();
      }
    });

    it("CampoLivre cancela timer pendente no unmount sem disparar salvamento tardio", async () => {
      vi.useFakeTimers();
      try {
        invokeCommandMock.mockImplementation((cmd: string) => {
          if (cmd === "anotacoes_ler") {
            return Promise.resolve({
              ok: true,
              semArquivo: false,
              caminho: "2026-10.md",
              doc: {
                competencia: { ano: 2026, mes: "10" },
                pendentes: 0,
                itens: [],
                ordemLeitura: [],
                livre: "Texto inicial",
              },
              outros: [],
              mesFechado: null,
              erro: null,
            });
          }
          if (cmd === "anotacoes_definir_livre") {
            return Promise.resolve({ ok: true, doc: null, erro: null });
          }
          return Promise.resolve("");
        });

        const { unmount } = renderComQuery(<Anotacoes pedidoDeFoco={{ alvo: "texto-livre", seq: 1 }} />);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(50);
        });

        const campo = screen.getByRole("textbox", { name: "Não esquecer" });
        fireEvent.change(campo, { target: { value: "Rascunho cancelado" } });
        unmount();

        await act(async () => {
          await vi.advanceTimersByTimeAsync(1000);
        });

        expect(invokeCommandMock).not.toHaveBeenCalledWith("anotacoes_definir_livre", expect.anything());
      } finally {
        vi.useRealTimers();
      }
    });

    it("atualiza a data de referência na virada da meia-noite usando useHoje()", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 0));
      try {
        invokeCommandMock.mockImplementation((cmd: string) => {
          if (cmd === "anotacoes_ler") {
            return Promise.resolve({
              ok: true,
              semArquivo: false,
              caminho: "2026-12.md",
              doc: {
                competencia: undefined,
                pendentes: 0,
                itens: [],
                ordemLeitura: [],
                livre: "",
              },
              outros: [],
              mesFechado: null,
              erro: null,
            });
          }
          return Promise.resolve("");
        });

        renderComQuery(<Anotacoes />);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(50);
        });
        expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/Anotações de (Dezembro|dez)\/2026/i);

        await act(async () => {
          await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
        });
        expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/Anotações de (Janeiro|jan)\/2027/i);
      } finally {
        vi.useRealTimers();
      }
    });

    it("atalho Alt+← / Alt+→ é ignorado quando há [role='alertdialog'] aberto", async () => {
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-10.md",
            doc: {
              competencia: { ano: 2026, mes: "10" },
              pendentes: 0,
              itens: [],
              ordemLeitura: [],
              livre: "",
            },
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        return Promise.resolve("");
      });

      renderComQuery(<Anotacoes />);
      await screen.findByRole("heading", { level: 2 });

      const alertdialog = document.createElement("div");
      alertdialog.setAttribute("role", "alertdialog");
      document.body.appendChild(alertdialog);
      try {
        fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true });
        await new Promise((r) => setTimeout(r, 30));
        const chamadasLer = invokeCommandMock.mock.calls.filter((c) => c[0] === "anotacoes_ler");
        expect(chamadasLer).toHaveLength(1);
      } finally {
        document.body.removeChild(alertdialog);
      }
    });

    it("erro ao buscar versões mostra alerta e botão 'Tentar de novo' em vez de estado vazio", async () => {
      let falhar = true;
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-10.md",
            doc: {
              competencia: { ano: 2026, mes: "10" },
              pendentes: 0,
              itens: [],
              ordemLeitura: [],
              livre: "",
            },
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_versoes") {
          if (falhar) return Promise.reject(new Error("disco indisponível"));
          return Promise.resolve({
            ok: true,
            competencia: null,
            versoes: [{ caminho: "C:/v1.md", nome: "Versão de 20/10" }],
          });
        }
        return Promise.resolve("");
      });

      renderComQuery(<Anotacoes pedidoDeFoco={{ alvo: "versoes", seq: 1 }} />);
      await screen.findByRole("dialog", { name: "Versões e histórico" });

      const alerta = await screen.findByRole("alert");
      expect(alerta).toHaveTextContent("Não foi possível carregar as versões.");
      expect(screen.queryByText("Nenhuma versão anterior guardada para este mês.")).not.toBeInTheDocument();

      falhar = false;
      fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
      expect(await screen.findByText("Versão de 20/10")).toBeInTheDocument();
    });

    it("voltar ao mês vivo pelo seletor restaura leitura sem chave (B-EX-14)", async () => {
      const chamadasAnotacoesLer: unknown[] = [];
      const docValido = {
        competencia: { ano: 2026, mes: "11" },
        pendentes: 0,
        itens: [],
        ordemLeitura: [],
        livre: "",
      };
      invokeCommandMock.mockImplementation((cmd: string, args: any) => {
        if (cmd === "anotacoes_ler") {
          chamadasAnotacoesLer.push(args?.mes ?? null);
          return Promise.resolve({
            ok: true,
            caminho: "C:/Vencimento Contas 2026.txt",
            doc: docValido,
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_meses") {
          return Promise.resolve({
            vivo: { ano: 2026, mes: "11" },
            fechados: [{ ano: 2026, mes: "10" }],
          });
        }
        return Promise.resolve("");
      });

      renderComQuery(<Anotacoes ativa={true} />);
      await screen.findByRole("button", { name: /nov 2026/i });

      // 1a chamada inicial de anotacoes_ler sem mes (null)
      expect(chamadasAnotacoesLer).toEqual([null]);

      // Navega para o mês anterior (Outubro) com Alt+ArrowLeft
      fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true });

      await waitFor(() => {
        expect(chamadasAnotacoesLer).toEqual([null, "2026-10"]);
      });

      // Retorna para o mês vivo (Novembro) com Alt+ArrowRight
      fireEvent.keyDown(window, { key: "ArrowRight", altKey: true });

      // A 3a chamada deve ter mes: null (não "2026-11"), para carregar o arquivo vivo da raiz!
      await waitFor(() => {
        expect(chamadasAnotacoesLer.length).toBe(3);
      });
      expect(chamadasAnotacoesLer[2]).toBe(null);
    });

    // [REGRESSAO B2-EX-5] fechar diálogo Não esquecer com Esc antes dos 600ms do debounce salva o texto.
    it("fechar diálogo Não esquecer com Esc antes do debounce salva o texto pendente", async () => {
      vi.useFakeTimers();
      try {
        invokeCommandMock.mockImplementation((cmd: string) => {
          if (cmd === "anotacoes_ler") {
            return Promise.resolve({
              ok: true,
              semArquivo: false,
              caminho: "2026-10.md",
              doc: {
                competencia: { ano: 2026, mes: "10" },
                pendentes: 0,
                itens: [],
                ordemLeitura: [],
                livre: "Texto inicial",
              },
              outros: [],
              mesFechado: null,
              erro: null,
            });
          }
          if (cmd === "anotacoes_definir_livre") {
            return Promise.resolve({
              ok: true,
              doc: {
                competencia: { ano: 2026, mes: "10" },
                pendentes: 0,
                itens: [],
                ordemLeitura: [],
                livre: "Ligar para o síndico",
              },
              erro: null,
            });
          }
          return Promise.resolve("");
        });

        renderComQuery(<Anotacoes pedidoDeFoco={{ alvo: "texto-livre", seq: 1 }} />);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(50);
        });

        const campo = screen.getByRole("textbox", { name: "Não esquecer" });
        fireEvent.change(campo, { target: { value: "Ligar para o síndico" } });

        await act(async () => {
          fireEvent.keyDown(campo, { key: "Escape", code: "Escape" });
        });

        expect(invokeCommandMock).toHaveBeenCalledWith("anotacoes_definir_livre", {
          texto: "Ligar para o síndico",
        });
      } finally {
        vi.useRealTimers();
      }
    });

    // [REGRESSAO B2-EX-6] trocar de mês limpa banner de erro de operação anterior e do FormNovaConta.
    it("trocar de mês limpa banner de erro de operação anterior", async () => {
      const docVivo = {
        competencia: { ano: 2026, mes: "11" },
        pendentes: 1,
        itens: [{ linha: 1, numero: 1, status: null, nome: "Luz", dia: 10, valorCentavos: 10000, destaque: false, atrasado: false, ambiguo: false }],
        ordemLeitura: [0],
        livre: "",
      };
      const docOut = {
        competencia: { ano: 2026, mes: "10" },
        pendentes: 0,
        itens: [],
        ordemLeitura: [],
        livre: "",
      };

      invokeCommandMock.mockImplementation((cmd: string, args?: any) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: args?.mes ? "2026-10.txt" : "2026-11.txt",
            doc: args?.mes ? docOut : docVivo,
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_meses") {
          return Promise.resolve({ vivo: { ano: 2026, mes: "11" }, fechados: [{ ano: 2026, mes: "10" }] });
        }
        if (cmd === "anotacoes_definir_status") {
          return Promise.resolve({ ok: false, erro: "erro de teste", conflito: false });
        }
        if (cmd === "anotacoes_adicionar_item") {
          return Promise.resolve({ ok: false, erro: "erro de adição", conflito: false });
        }
        return Promise.resolve("");
      });

      renderComQuery(<Anotacoes />);
      const mover = await screen.findByRole("button", { name: "Luz: mover para Pagar" });
      fireEvent.click(mover);
      expect(await screen.findByText(/Não salvou — erro de teste/)).toBeInTheDocument();

      fireEvent.change(screen.getByPlaceholderText("+ conta"), { target: { value: "Gás" } });
      fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));
      expect(await screen.findByText(/Não salvou — erro de adição/)).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Mês anterior" }));
      await screen.findByRole("button", { name: /out 2026/i });

      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    // [REGRESSAO B2-EX-6] Recarregar e dispensar limpam o banner de erro nas Anotações.
    it("clicar em Recarregar e dispensar erro limpam o banner de erro", async () => {
      let falharStatus = true;
      const docVivo = {
        competencia: { ano: 2026, mes: "11" },
        pendentes: 1,
        itens: [{ linha: 1, numero: 1, status: null, nome: "Luz", dia: 10, valorCentavos: 10000, destaque: false, atrasado: false, ambiguo: false }],
        ordemLeitura: [0],
        livre: "",
      };

      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({ ok: true, semArquivo: false, caminho: "2026-11.txt", doc: docVivo, outros: [], mesFechado: null, erro: null });
        }
        if (cmd === "anotacoes_definir_status") {
          return Promise.resolve(
            falharStatus
              ? { ok: false, erro: "Arquivo alterado por outro aplicativo.", conflito: true }
              : { ok: true, doc: { ...docVivo, itens: [{ ...docVivo.itens[0], status: "falta" }] }, erro: null },
          );
        }
        return Promise.resolve("");
      });

      renderComQuery(<Anotacoes />);
      fireEvent.click(await screen.findByRole("button", { name: "Luz: mover para Pagar" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Arquivo alterado por outro aplicativo.");

      fireEvent.click(screen.getByRole("button", { name: "Recarregar" }));
      await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());

      // Erro sem conflito pode ser dispensado pelo botão X
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({ ok: true, semArquivo: false, caminho: "2026-11.txt", doc: docVivo, outros: [], mesFechado: null, erro: null });
        }
        if (cmd === "anotacoes_definir_status") {
          return Promise.resolve({ ok: false, erro: "Disco cheio", conflito: false });
        }
        return Promise.resolve("");
      });
      fireEvent.click(await screen.findByRole("button", { name: "Luz: mover para Pagar" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Não salvou — Disco cheio");
      fireEvent.click(screen.getByRole("button", { name: "Dispensar erro" }));
      await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
      void falharStatus;
    });

    // [REGRESSAO B2-EX-6] erro ao Desfazer remoção avisa só no toast sem prender banner duplicado.
    it("erro ao Desfazer remoção (restaurar_texto com ok: false) avisa só no toast sem prender role='alert'", async () => {
      const docInicial = {
        competencia: { ano: 2026, mes: "11" },
        pendentes: 1,
        itens: [{ linha: 1, numero: 1, status: null, nome: "Luz", dia: 10, valorCentavos: 10000, destaque: false, atrasado: false, ambiguo: false }],
        ordemLeitura: [0],
        livre: "",
      };
      const docSemLuz = { ...docInicial, pendentes: 0, itens: [], ordemLeitura: [] };

      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({ ok: true, semArquivo: false, caminho: "2026-11.txt", doc: docInicial, outros: [], mesFechado: null, erro: null });
        }
        if (cmd === "anotacoes_remover_item") {
          return Promise.resolve({ ok: true, doc: docSemLuz, textoAnterior: "antes", textoPosterior: "depois", erro: null });
        }
        if (cmd === "anotacoes_restaurar_texto") {
          return Promise.resolve({ ok: false, erro: "as anotações mudaram depois da remoção", conflito: false });
        }
        return Promise.resolve("");
      });

      renderComQuery(<Anotacoes />);
      fireEvent.click(await screen.findByRole("button", { name: "Remover Luz" }));
      fireEvent.click(await screen.findByRole("button", { name: "Desfazer" }));

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          "Não deu para desfazer: as anotações mudaram depois da remoção.",
          expect.anything(),
        ),
      );
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
  });

  describe("Interatividade Lote 3 (INT-EX-S1..S11)", () => {
    const docUmItem = {
      competencia: { ano: "2026", mes: "05" },
      pendentes: 1,
      itens: [
        {
          linha: 1,
          numero: 1,
          status: null as StatusAnotacao | null,
          nome: "Luz",
          dia: 10,
          valorCentavos: 18000,
          destaque: false,
          atrasado: false,
          ambiguo: false,
        },
      ],
      ordemLeitura: [0],
      livre: "Texto inicial",
    };

    it("INT-EX-S1: Ctrl+Z desfaz remoção da última conta com foco em Nova conta (sem blur) e preserva desfazer nativo quando há texto", async () => {
      const textoAnterior = "# 2026-05\n1. Luz 10 180,00";
      const textoPosterior = "# 2026-05\n";
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-05.md",
            doc: docUmItem,
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_remover_item") {
          return Promise.resolve({
            ok: true,
            doc: { ...docUmItem, pendentes: 0, itens: [], ordemLeitura: [] },
            textoAnterior,
            textoPosterior,
            erro: null,
          });
        }
        if (cmd === "anotacoes_restaurar_texto") {
          return Promise.resolve({ ok: true, doc: docUmItem, erro: null });
        }
        return Promise.resolve("");
      });

      const user = userEvent.setup();
      renderComQuery(<AnotacoesComCtrlZ />);
      await user.click(await screen.findByRole("button", { name: "Remover Luz" }));

      const campoNome = document.getElementById("anotacoes-novo-nome") as HTMLInputElement;
      expect(campoNome).toHaveFocus();

      // Se houver texto digitado no campo, Ctrl+Z preserva desfazer nativo e não restaura remoção
      await user.type(campoNome, "Água");
      const evComTexto = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
      campoNome.dispatchEvent(evComTexto);
      expect(evComTexto.defaultPrevented).toBe(false);
      expect(invokeCommandMock).not.toHaveBeenCalledWith("anotacoes_restaurar_texto", expect.anything());

      // Com os campos vazios e foco em Nova conta (sem blur), Ctrl+Z desfaz a remoção
      await user.clear(campoNome);
      expect(campoNome).toHaveFocus();
      await user.keyboard("{Control>}z{/Control}");

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("anotacoes_restaurar_texto", {
          texto: textoAnterior,
          esperado: textoPosterior,
        });
      });
    });

    it("INT-EX-S2: dia inválido anuncia em role='alert' e move foco para o campo Dia", async () => {
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-05.md",
            doc: { ...docUmItem, pendentes: 0, itens: [], ordemLeitura: [] },
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        return Promise.resolve("");
      });

      renderComQuery(<Anotacoes />);
      await screen.findByRole("heading", { level: 2 });

      const campoNome = screen.getByPlaceholderText("+ conta");
      const campoDia = screen.getByPlaceholderText("Dia");
      fireEvent.change(campoNome, { target: { value: "Internet" } });
      fireEvent.change(campoDia, { target: { value: "32" } });
      fireEvent.keyDown(campoNome, { key: "Enter" });

      const alertaDia = await screen.findByRole("alert");
      expect(alertaDia).toHaveAttribute("id", "anotacoes-novo-dia-erro");
      expect(alertaDia).toHaveTextContent("Dia deve ser entre 1 e 31.");
      expect(campoDia).toHaveFocus();
    });

    it("INT-EX-S3: Dispensar erro (Anotacoes e FormNovaConta) e Recarregar devolvem foco para Nova conta", async () => {
      let acao: "conflito" | "erro" = "conflito";
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-05.md",
            doc: docUmItem,
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_definir_status") {
          return Promise.resolve(
            acao === "conflito"
              ? { ok: false, erro: "Conflito externo", conflito: true }
              : { ok: false, erro: "Disco cheio", conflito: false },
          );
        }
        if (cmd === "anotacoes_adicionar_item") {
          return Promise.resolve({ ok: false, erro: "Falha ao adicionar", conflito: false });
        }
        return Promise.resolve("");
      });

      const user = userEvent.setup();
      renderComQuery(<Anotacoes />);
      const campoNome = (await screen.findByPlaceholderText("+ conta")) as HTMLInputElement;

      // 1. Recarregar em Anotacoes
      await user.click(screen.getByRole("button", { name: "Luz: mover para Pagar" }));
      const btnRecarregar = await screen.findByRole("button", { name: "Recarregar" });
      await user.click(btnRecarregar);
      expect(campoNome).toHaveFocus();

      // 2. Dispensar erro em Anotacoes
      acao = "erro";
      await user.click(screen.getByRole("button", { name: "Luz: mover para Pagar" }));
      const btnDispensarAnotacoes = await screen.findByRole("button", { name: "Dispensar erro" });
      await user.click(btnDispensarAnotacoes);
      expect(campoNome).toHaveFocus();

      // 3. Dispensar erro em FormNovaConta
      await user.type(campoNome, "Gás");
      await user.click(screen.getByRole("button", { name: "Adicionar" }));
      const btnDispensarForm = await screen.findByRole("button", { name: "Dispensar erro" });
      await user.click(btnDispensarForm);
      expect(campoNome).toHaveFocus();
    });

    it("INT-EX-S4 e INT-EX-S10: Desfazer marca aria-disabled/aria-busy em voo, Remover respeita removendo e ícones X têm aria-hidden='true'", async () => {
      let resolverRestaurar!: (v: unknown) => void;
      const docDois = {
        ...docUmItem,
        pendentes: 2,
        itens: [
          docUmItem.itens[0],
          { ...docUmItem.itens[0], linha: 2, numero: 2, nome: "Água" },
        ],
        ordemLeitura: [0, 1],
      };

      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-05.md",
            doc: docDois,
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_remover_item") {
          return Promise.resolve({
            ok: true,
            doc: { ...docDois, pendentes: 1, itens: [docDois.itens[1]], ordemLeitura: [0] },
            textoAnterior: "antes",
            textoPosterior: "depois",
            erro: null,
          });
        }
        if (cmd === "anotacoes_restaurar_texto") {
          return new Promise((r) => {
            resolverRestaurar = r;
          });
        }
        if (cmd === "anotacoes_definir_status") {
          return Promise.resolve({ ok: false, erro: "Disco cheio", conflito: false });
        }
        if (cmd === "anotacoes_adicionar_item") {
          return Promise.resolve({ ok: false, erro: "Erro form", conflito: false });
        }
        return Promise.resolve("");
      });

      const user = userEvent.setup();
      renderComQuery(<Anotacoes />);
      await user.click(await screen.findByRole("button", { name: "Remover Luz" }));

      const btnDispensarAviso = await screen.findByRole("button", { name: "Dispensar aviso" });
      expect(btnDispensarAviso.querySelector("svg")).toHaveAttribute("aria-hidden", "true");

      const btnDesfazer = screen.getByRole("button", { name: "Desfazer" });
      await user.click(btnDesfazer);
      expect(btnDesfazer).toHaveAttribute("aria-disabled", "true");
      expect(btnDesfazer).toHaveAttribute("aria-busy", "true");
      await act(async () => resolverRestaurar({ ok: false, doc: null, erro: "Mudou por fora" }));
      expect(document.getElementById("anotacoes-novo-nome")).toHaveFocus();

      await user.click(screen.getByRole("button", { name: "Água: mover para Pagar" }));
      const btnDispensarErro = await screen.findByRole("button", { name: "Dispensar erro" });
      expect(btnDispensarErro.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
      await user.click(btnDispensarErro);

      await user.type(screen.getByPlaceholderText("+ conta"), "Gás");
      await user.click(screen.getByRole("button", { name: "Adicionar" }));
      const btnDispensarForm = await screen.findByRole("button", { name: "Dispensar erro" });
      expect(btnDispensarForm.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    });

    it("INT-EX-S5: botões Abrir em Versões diferenciam nome acessível e travam clique duplo com aria-disabled", async () => {
      let resolverAbrir!: (v: unknown) => void;
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-05.md",
            doc: docUmItem,
            outros: [{ caminho: "C:/2026-04.md", nome: "2026-04" }],
            mesFechado: null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_versoes") {
          return Promise.resolve({
            ok: true,
            competencia: null,
            versoes: [
              { caminho: "C:/v1.md", nome: "Versão de 20/05" },
              { caminho: "C:/v2.md", nome: "Versão de 19/05" },
            ],
          });
        }
        if (cmd === "anotacoes_abrir") {
          return new Promise((r) => {
            resolverAbrir = r;
          });
        }
        return Promise.resolve("");
      });

      const user = userEvent.setup();
      renderComQuery(<Anotacoes pedidoDeFoco={{ alvo: "versoes", seq: 1 }} />);

      const btnV1 = await screen.findByRole("button", { name: "Abrir Versão de 20/05" });
      const btnV2 = screen.getByRole("button", { name: "Abrir Versão de 19/05" });
      const btnOutro = screen.getByRole("button", { name: "2026-04" });
      expect(btnV1).toBeInTheDocument();
      expect(btnV2).toBeInTheDocument();

      await user.click(btnV1);
      expect(btnV1).toHaveAttribute("aria-disabled", "true");
      expect(btnV2).toHaveAttribute("aria-disabled", "true");
      expect(btnOutro).toHaveAttribute("aria-disabled", "true");

      await user.click(btnV2);
      expect(invokeCommandMock.mock.calls.filter((c) => c[0] === "anotacoes_abrir")).toHaveLength(1);

      await act(async () => resolverAbrir({ ok: true, erro: null }));
    });

    it("INT-EX-S7: TotalAnotado usa role='group' com rótulo acessível e span sr-only", async () => {
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-05.md",
            doc: docUmItem,
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        return Promise.resolve("");
      });

      renderComQuery(<Anotacoes />);
      const grupo = await screen.findByRole("group", { name: "Anotado no mês" });
      expect(within(grupo).getByText("Anotado no mês")).toHaveClass("sr-only");
      expect(grupo).toHaveTextContent(/180,00/);
    });

    it("INT-EX-S8: CampoLivre marca aria-invalid/aria-describedby em erro e limpa ao digitar; FormNovaConta limpa erro no onChange", async () => {
      vi.useFakeTimers();
      try {
        invokeCommandMock.mockImplementation((cmd: string) => {
          if (cmd === "anotacoes_ler") {
            return Promise.resolve({
              ok: true,
              semArquivo: false,
              caminho: "2026-05.md",
              doc: docUmItem,
              outros: [],
              mesFechado: null,
              erro: null,
            });
          }
          if (cmd === "anotacoes_definir_livre") {
            return Promise.resolve({ ok: false, doc: null, erro: "Disco cheio" });
          }
          if (cmd === "anotacoes_adicionar_item") {
            return Promise.resolve({ ok: false, doc: null, erro: "Erro ao gravar" });
          }
          return Promise.resolve("");
        });

        renderComQuery(<Anotacoes pedidoDeFoco={{ alvo: "texto-livre", seq: 1 }} />);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(50);
        });

        const campoLivre = screen.getByRole("textbox", { name: "Não esquecer" });
        fireEvent.change(campoLivre, { target: { value: "Anotação X" } });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(700);
        });

        const alertaLivre = screen.getByRole("alert");
        expect(alertaLivre).toHaveAttribute("id", "anotacoes-livre-erro");
        expect(campoLivre).toHaveAttribute("aria-invalid", "true");
        expect(campoLivre.getAttribute("aria-describedby")).toContain("anotacoes-livre-erro");

        fireEvent.change(campoLivre, { target: { value: "Anotação Y" } });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        expect(campoLivre).not.toHaveAttribute("aria-invalid", "true");

        fireEvent.click(screen.getByRole("button", { name: "Fechar janela" }));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(700);
        });
        const btnDispensar = screen.queryByRole("button", { name: "Dispensar erro" });
        if (btnDispensar) fireEvent.click(btnDispensar);

        const campoNome = screen.getByPlaceholderText("+ conta");
        fireEvent.change(campoNome, { target: { value: "Gás" } });
        await act(async () => {
          fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));
          await vi.advanceTimersByTimeAsync(50);
        });
        expect(screen.getByRole("alert")).toHaveTextContent("Não salvou — Erro ao gravar");

        fireEvent.change(campoNome, { target: { value: "Gás 2" } });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it("INT-EX-S10: Versões usa role='status' no carregamento e aria-disabled/aria-busy em Tentar de novo", async () => {
      let resolverVersoes!: (v: unknown) => void;
      let tentativas = 0;
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-05.md",
            doc: docUmItem,
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_versoes") {
          tentativas++;
          if (tentativas === 1) {
            return new Promise((r) => {
              resolverVersoes = r;
            });
          }
          return new Promise(() => {});
        }
        return Promise.resolve("");
      });

      const user = userEvent.setup();
      renderComQuery(<Anotacoes pedidoDeFoco={{ alvo: "versoes", seq: 1 }} />);

      const carregando = await screen.findByText("Carregando versões…");
      expect(carregando).toHaveAttribute("role", "status");

      await act(async () => resolverVersoes(Promise.reject(new Error("falha"))));
      const alerta = await screen.findByRole("alert");
      const btnTentar = within(alerta).getByRole("button", { name: "Tentar de novo" });
      await user.click(btnTentar);
      await waitFor(() => {
        expect(btnTentar).toHaveAttribute("aria-disabled", "true");
        expect(btnTentar).toHaveAttribute("aria-busy", "true");
      });
    });

    it("INT-EX-S11: Escape no FormNovaConta limpa rascunho de nome, dia e erros", async () => {
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-05.md",
            doc: { ...docUmItem, pendentes: 0, itens: [], ordemLeitura: [] },
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_adicionar_item") {
          return Promise.resolve({ ok: false, doc: null, erro: "Falha ao gravar" });
        }
        return Promise.resolve("");
      });

      const user = userEvent.setup();
      renderComQuery(<Anotacoes />);
      const campoNome = (await screen.findByPlaceholderText("+ conta")) as HTMLInputElement;
      const campoDia = screen.getByPlaceholderText("Dia") as HTMLInputElement;

      await user.type(campoNome, "Internet");
      await user.type(campoDia, "99");
      await user.click(screen.getByRole("button", { name: "Adicionar" }));
      expect(screen.getByText("Dia deve ser entre 1 e 31.")).toBeInTheDocument();

      await user.keyboard("{Escape}");
      expect(campoNome).toHaveValue("");
      expect(campoDia).toHaveValue("");
      expect(screen.queryByText("Dia deve ser entre 1 e 31.")).not.toBeInTheDocument();

      await user.type(campoNome, "Luz");
      await user.click(screen.getByRole("button", { name: "Adicionar" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Não salvou — Falha ao gravar");

      campoNome.focus();
      await user.keyboard("{Escape}");
      expect(campoNome).toHaveValue("");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("parcela (+/-) e edição inline gravam via IPC e oferecem Desfazer", async () => {
      const docInicial = {
        competencia: { ano: "2026", mes: "12" },
        pendentes: 0,
        itens: [
          {
            linha: 1,
            numero: 1,
            status: "ok" as const,
            nome: "Seguro Auto (1/3)",
            textoEditavel: "Seguro Auto (1/3) - 320,00",
            parcela: { atual: 1, total: 3 },
            dia: 1,
            valorCentavos: 32_000,
            destaque: false,
            atrasado: false,
            ambiguo: false,
          },
        ],
        ordemLeitura: [0],
        livre: "",
      };
      const docEditado = {
        ...docInicial,
        itens: [
          {
            ...docInicial.itens[0],
            nome: "Seguro Auto (2/3)",
            textoEditavel: "Seguro Auto (2/3) - 320,00",
            parcela: { atual: 2, total: 3 },
          },
        ],
      };

      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_meses") {
          return Promise.resolve({ vivo: { ano: 2026, mes: "DEZ" }, fechados: [] });
        }
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-12.txt",
            doc: docInicial,
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_definir_parcela") {
          return Promise.resolve({
            ok: true,
            doc: docEditado,
            textoAnterior: "DEZ26\n1) Seguro Auto (1/3) - 320,00 OK\n",
            textoPosterior: "DEZ26\n1) Seguro Auto (2/3) - 320,00 OK\n",
          });
        }
        if (cmd === "anotacoes_restaurar_texto") {
          return Promise.resolve({ ok: true, doc: docInicial });
        }
        return Promise.resolve({ ok: true });
      });

      const user = userEvent.setup();
      renderComQuery(<AnotacoesComCtrlZ />);

      const btnAvancar = await screen.findByRole("button", { name: /Avançar parcela de Seguro Auto/i });
      await user.click(btnAvancar);

      expect(invokeCommandMock).toHaveBeenCalledWith("anotacoes_definir_parcela", {
        linha: 1,
        atual: 2,
        total: 3,
      });
      expect(await screen.findByText("2/3")).toBeInTheDocument();

      await user.keyboard("{Control>}z{/Control}");
      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("anotacoes_restaurar_texto", {
          texto: "DEZ26\n1) Seguro Auto (1/3) - 320,00 OK\n",
          esperado: "DEZ26\n1) Seguro Auto (2/3) - 320,00 OK\n",
        });
      });
    });

    it("B-EX-5: sucesso de mutação limpa erro anterior de qualquer mutação irmã no banner", async () => {
      const user = userEvent.setup();
      const docInicial = {
        competencia: { ano: "2026", mes: "12" },
        pendentes: 1,
        ordemLeitura: [0],
        livre: "",
        itens: [
          {
            linha: 1,
            numero: 1,
            status: "falta" as StatusAnotacao,
            nome: "Seguro Auto (1/3)",
            textoEditavel: "Seguro Auto (1/3) - 320,00",
            parcela: { atual: 1, total: 3 },
            dia: 10,
            valorCentavos: 32000,
            destaque: false,
            atrasado: false,
            ambiguo: false,
          },
        ],
      };

      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_meses") {
          return Promise.resolve({ vivo: { ano: 2026, mes: "DEZ" }, fechados: [] });
        }
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({ ok: true, semArquivo: false, caminho: "2026-12.txt", doc: docInicial, outros: [], mesFechado: null, erro: null });
        }
        if (cmd === "anotacoes_definir_parcela") {
          return Promise.resolve({ ok: false, erro: "Falha na parcela" });
        }
        if (cmd === "anotacoes_definir_status") {
          return Promise.resolve({ ok: true, doc: docInicial, erro: null });
        }
        return Promise.resolve({ ok: true, doc: docInicial, erro: null });
      });

      renderComQuery(<Anotacoes />);
      await user.click(await screen.findByRole("button", { name: /Avançar parcela de Seguro Auto/i }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Não salvou — Falha na parcela");

      await user.click(screen.getByRole("button", { name: /Seguro Auto.*marcar como pago/i }));
      await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    });

    it("B-EX-6: duas linhas em voo simultâneas mantêm aria-disabled independente e remover respeita linhasEmVoo", async () => {
      let resolverLinha1!: (v: unknown) => void;
      let resolverLinha2!: (v: unknown) => void;
      const docDois = {
        competencia: { ano: "2026", mes: "12" },
        pendentes: 2,
        ordemLeitura: [0, 1],
        livre: "",
        itens: [
          { linha: 1, numero: 1, status: null, nome: "Luz", dia: 10, valorCentavos: 18000, destaque: false, atrasado: false, ambiguo: false },
          { linha: 2, numero: 2, status: null, nome: "Água", dia: 12, valorCentavos: 9000, destaque: false, atrasado: false, ambiguo: false },
        ],
      };

      invokeCommandMock.mockImplementation((cmd: string, args?: { linha?: number }) => {
        if (cmd === "anotacoes_meses") return Promise.resolve({ vivo: { ano: 2026, mes: "DEZ" }, fechados: [] });
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({ ok: true, semArquivo: false, caminho: "2026-12.txt", doc: docDois, outros: [], mesFechado: null, erro: null });
        }
        if (cmd === "anotacoes_definir_status") {
          return new Promise((r) => {
            if (args?.linha === 1) resolverLinha1 = r;
            else resolverLinha2 = r;
          });
        }
        if (cmd === "anotacoes_remover_item") {
          return Promise.resolve({ ok: true, doc: docDois, erro: null });
        }
        return Promise.resolve({ ok: true });
      });

      renderComQuery(<Anotacoes />);
      const btnLuz = await screen.findByRole("button", { name: "Luz: mover para Pagar" });
      const btnAgua = screen.getByRole("button", { name: "Água: mover para Pagar" });

      fireEvent.click(btnLuz);
      fireEvent.click(btnAgua);

      expect(btnLuz).toHaveAttribute("aria-disabled", "true");
      expect(btnAgua).toHaveAttribute("aria-disabled", "true");
      await waitFor(() => expect(resolverLinha1).toBeTypeOf("function"));
      await waitFor(() => expect(resolverLinha2).toBeTypeOf("function"));

      // Linha 2 termina antes — Linha 1 deve CONTINUAR desabilitada em voo!
      await act(async () => resolverLinha2({ ok: true, doc: docDois, erro: null }));
      expect(btnAgua).not.toHaveAttribute("aria-disabled", "true");
      expect(btnLuz).toHaveAttribute("aria-disabled", "true");

      // Remover na linha 1 enquanto ela ainda está em voo não pode disparar anotacoes_remover_item
      fireEvent.click(screen.getByRole("button", { name: "Remover Luz" }));
      expect(invokeCommandMock).not.toHaveBeenCalledWith("anotacoes_remover_item", expect.anything());

      await act(async () => resolverLinha1({ ok: true, doc: docDois, erro: null }));
      expect(btnLuz).not.toHaveAttribute("aria-disabled", "true");
    });

    it("virada do dia via useHoje invalida anotações para reavaliar atrasos", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 9, 10, 23, 59, 59, 500));
      let leitura = 0;
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "anotacoes_meses") return Promise.resolve({ vivo: { ano: 2026, mes: "OUT" }, fechados: [] });
        if (cmd === "anotacoes_ler") {
          leitura += 1;
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "anotacoes.txt",
            doc: {
              competencia: { ano: 2026, mes: "OUT" },
              pendentes: 1,
              ordemLeitura: [0],
              livre: "",
              itens: [
                {
                  linha: 1,
                  numero: 1,
                  status: "falta",
                  nome: "Luz",
                  dia: 10,
                  valorCentavos: 18000,
                  destaque: false,
                  atrasado: leitura > 1,
                  ambiguo: false,
                },
              ],
            },
            outros: [],
            mesFechado: null,
            erro: null,
          });
        }
        return Promise.resolve({ ok: true });
      });

      try {
        renderComQuery(<Anotacoes />);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1);
        });
        expect(screen.getByText("dia 10")).toBeInTheDocument();

        await act(async () => {
          await vi.advanceTimersByTimeAsync(2_000);
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(50);
        });
        expect(leitura).toBeGreaterThanOrEqual(2);
        expect(screen.getByText("venceu dia 10")).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it("mutação que resolve após troca de mês não vaza desfazer nem Ctrl+Z para o mês novo", async () => {
      let resolverStatus!: (v: unknown) => void;
      const docAbril = {
        ...docUmItem,
        competencia: { ano: 2026, mes: "04" },
        itens: [
          {
            linha: 1,
            numero: 1,
            status: "falta" as const,
            nome: "Aluguel",
            dia: 5,
            valorCentavos: 120000,
            destaque: false,
            atrasado: false,
            ambiguo: false,
          },
        ],
      };

      invokeCommandMock.mockImplementation((cmd: string, args?: { mes?: string | null }) => {
        if (cmd === "anotacoes_meses") {
          return Promise.resolve({ vivo: { ano: 2026, mes: "05" }, fechados: [{ ano: 2026, mes: "04" }] });
        }
        if (cmd === "anotacoes_ler") {
          const ehAbril = args?.mes === "2026-04";
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: ehAbril ? "2026-04.md" : "2026-05.md",
            doc: ehAbril ? docAbril : docUmItem,
            outros: [],
            mesFechado: ehAbril ? "2026-04" : null,
            erro: null,
          });
        }
        if (cmd === "anotacoes_definir_status") {
          return new Promise((r) => {
            resolverStatus = r;
          });
        }
        return Promise.resolve({ ok: true });
      });

      renderComQuery(<AnotacoesComCtrlZ />);
      const btnMover = await screen.findByRole("button", { name: "Luz: mover para Pagar" });
      fireEvent.click(btnMover);

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("anotacoes_definir_status", { linha: 1, status: "falta" });
      });

      fireEvent.click(screen.getByRole("button", { name: "Mês anterior" }));
      expect(await screen.findByText("Aluguel")).toBeInTheDocument();

      await act(async () => {
        resolverStatus({
          ok: true,
          doc: {
            ...docUmItem,
            itens: [{ ...docUmItem.itens[0], status: "falta" as const }],
          },
          erro: null,
        });
        await new Promise((r) => setTimeout(r, 0));
      });

      expect(toastSuccess).not.toHaveBeenCalled();

      fireEvent.keyDown(window, { key: "z", ctrlKey: true });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
      const chamadasStatus = invokeCommandMock.mock.calls.filter(([cmd]) => cmd === "anotacoes_definir_status");
      expect(chamadasStatus).toHaveLength(1);
    });
  });
});