import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContaSaida } from "@/types/domain";
import { ProximaAcaoCard } from "./ProximaAcaoCard";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() } }));

afterEach(() => {
  invokeCommandMock.mockReset();
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.error).mockReset();
});

const HOJE = new Date(2026, 8, 27);

function criarConta(overrides: Partial<ContaSaida> = {}): ContaSaida {
  return {
    id: "agua|2026-09",
    entidadeChave: "agua",
    entidadeNome: "Água",
    categoria: "Casa",
    competenciaAno: "2026",
    competenciaMes: "SET",
    competenciaOrigem: "pasta",
    parcela: null,
    arquivos: [],
    valorFinal: 150_00,
    previstoCentavos: null,
    vencimento: "2026-09-25",
    descontoValor: null,
    descontoAte: null,
    origem: "documento",
    consolidado: false,
    valoresDivergentes: false,
    confiancaBaixa: false,
    observacao: null,
    observacaoManual: null,
    statusManual: null,
    naoClassificado: false,
    avulso: false,
    ...overrides,
  };
}

function renderCard(conta: ContaSaida | null, extra: { aoPular?: (id: string) => void; podePular?: boolean } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <ProximaAcaoCard conta={conta} hoje={HOJE} totalDoMes={6} nomeMes="Setembro" {...extra} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

const PAGAR = /^Pagar /;

describe("ProximaAcaoCard", () => {
  it("sem PDF não há botão de PDF", () => {
    renderCard(criarConta({ arquivos: [] }));
    expect(screen.queryByRole("button", { name: /PDF/ })).toBeNull();
  });

  it("prazo usa âmbar para amanhã e vermelho para atrasada", () => {
    const { unmount } = renderCard(criarConta({ vencimento: "2026-09-28" }));
    expect(screen.getByText(/Vence amanhã/)).toHaveClass("text-warning");
    unmount();

    renderCard(criarConta({ vencimento: "2026-09-25" }));
    expect(screen.getByText(/Atrasada há 2 dias/)).toHaveClass("text-negative");
  });

  it("as ações ficam no DOM e alcançáveis por Tab em repouso", async () => {
    const usuario = userEvent.setup();
    renderCard(
      criarConta({
        arquivos: [
          {
            caminho: "/x/boleto.pdf",
            nomeArquivo: "boleto.pdf",
            nomeExibicao: "boleto",
            tipo: "documento",
            tamanho: 1,
            valorExtraidoCentavos: 150_00,
            confianca: "alta",
            vencimento: "2026-09-25",
            pdfComSenha: false,
          },
        ],
      }),
      { podePular: true, aoPular: () => {} },
    );
    const pagar = screen.getByRole("button", { name: /Pagar Água/ });
    const pdf = screen.getByRole("button", { name: /Abrir PDF de Água/ });
    const pular = screen.getByRole("button", { name: /Pular Água por agora/ });

    expect(pagar).not.toHaveClass("hidden");
    expect(pdf).not.toHaveClass("hidden");
    expect(pular).not.toHaveClass("hidden");

    pagar.focus();
    expect(pagar).toHaveFocus();
    await usuario.tab();
    expect(pdf).toHaveFocus();
    await usuario.tab();
    expect(pular).toHaveFocus();
  });

  it("sem conta pendente, diz que está tudo pago no mês", () => {
    renderCard(null);
    expect(screen.getByRole("heading", { name: "Nada para pagar agora" })).toBeInTheDocument();
    expect(
      screen.getByText("As 6 contas de setembro estão pagas. A próxima aparece quando o PDF chegar."),
    ).toBeInTheDocument();
  });

  it("mostra estado, nome e valor da conta da vez", () => {
    renderCard(criarConta());
    const regiao = screen.getByRole("region", { name: "Conta da vez" });
    expect(regiao).toHaveTextContent("Atrasada há 2 dias · sex 25/09");
    expect(screen.getByRole("heading", { name: "Água" })).toBeInTheDocument();
    expect(regiao).toHaveTextContent("R$ 150,00");
  });

  it("nome usa text-bill-name, valor usa text-bill-amount e Pagar usa Esmeralda Suave sem kbd", () => {
    renderCard(criarConta());
    const nome = screen.getByRole("heading", { name: "Água" });
    const valor = screen.getByText(/150,00/);
    const pagar = screen.getByRole("button", { name: PAGAR });
    expect(nome.closest(".text-bill-name")).not.toBeNull();
    expect(valor.closest(".text-bill-amount")).not.toBeNull();
    expect(pagar).toHaveClass("bg-esmeralda-bg", "border-esmeralda-border", "text-esmeralda-fg");
    expect(pagar.querySelector("kbd")).toBeNull();
  });

  it("chama aoMarcarPaga ao concluir e aoLimparUltimoPago ao desfazer", async () => {
    invokeCommandMock.mockResolvedValue(undefined);
    const aoMarcarPaga = vi.fn();
    const aoLimparUltimoPago = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <ProximaAcaoCard
            conta={criarConta()}
            hoje={HOJE}
            totalDoMes={6}
            nomeMes="Setembro"
            aoMarcarPaga={aoMarcarPaga}
            aoLimparUltimoPago={aoLimparUltimoPago}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: PAGAR }));
    await waitFor(() => expect(aoMarcarPaga).toHaveBeenCalledTimes(1));
    const registro = aoMarcarPaga.mock.calls[0][0];
    expect(registro.id).toBe("agua|2026-09");
    expect(registro.nome).toBe("Água");
    expect(registro.valorCentavos).toBe(150_00);
    await registro.desfazer();
    expect(aoLimparUltimoPago).toHaveBeenCalledWith("agua|2026-09");
  });

  // decisão D-VG-14 de 03/11: o ciano fica para a ação; prazo da semana é texto claro com ícone.
  it("«Vence em 2 dias» não usa o ciano do botão", () => {
    renderCard(criarConta({ vencimento: "2026-09-29" }));
    const prazo = screen.getByText(/Vence em 2 dias/);
    expect(prazo).not.toHaveClass("text-cta");
    expect(prazo).toHaveClass("text-fg-muted");
  });

  // decisão Opção 6 OLED: coluna centralizada com divisor inferior hairline, sem caixa nem fundo.
  it("a faixa da conta da vez usa divisor hairline sem fundo surface", () => {
    renderCard(criarConta());
    const regiao = screen.getByRole("region", { name: "Conta da vez" });
    expect(regiao).toHaveClass("border-hairline");
    expect(regiao).not.toHaveClass("rounded-[var(--radius-card)]");
    expect(regiao).not.toHaveClass("bg-surface");
  });

  it("vence hoje aparece escrito, não só pela cor", () => {
    renderCard(criarConta({ vencimento: "2026-09-27" }));
    expect(screen.getByText(/Vence hoje/)).toBeInTheDocument();
  });

  it("Pular por agora chama o pai e só aparece quando há outra conta na fila", () => {
    const aoPular = vi.fn();
    const { unmount } = renderCard(criarConta(), { aoPular, podePular: true });
    fireEvent.click(screen.getByRole("button", { name: /Pular Água por agora/ }));
    expect(aoPular).toHaveBeenCalledWith("agua|2026-09");
    unmount();
    renderCard(criarConta(), { aoPular, podePular: false });
    expect(screen.queryByRole("button", { name: /Pular .* por agora/ })).not.toBeInTheDocument();
  });

  it("ao abrir a aba, o foco vai para Marcar como paga para o Enter pagar", () => {
    renderCard(criarConta());
    expect(screen.getByRole("button", { name: PAGAR })).toHaveFocus();
  });

  it("clicar em 'Marcar como paga' chama data_save com status pago", async () => {
    invokeCommandMock.mockResolvedValue(undefined);
    renderCard(criarConta());
    fireEvent.click(screen.getByRole("button", { name: PAGAR }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("data_save", {
        id: "agua|2026-09",
        patch: { status: "pago" },
      }),
    );
  });

  it("clicar em 'Abrir PDF' chama file_open com o caminho do documento", async () => {
    invokeCommandMock.mockResolvedValue({ ok: true, erro: null });
    renderCard(
      criarConta({
        arquivos: [
          { caminho: "/x/comprovante.pdf", nomeArquivo: "comprovante.pdf", nomeExibicao: "comprovante", tipo: "comprovante", tamanho: 1, valorExtraidoCentavos: null, confianca: "nenhuma", vencimento: null, pdfComSenha: false },
          { caminho: "/x/boleto.pdf", nomeArquivo: "boleto.pdf", nomeExibicao: "boleto", tipo: "documento", tamanho: 1, valorExtraidoCentavos: 150_00, confianca: "alta", vencimento: "2026-09-25", pdfComSenha: false },
        ],
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: /Abrir PDF de Água/ }));
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("file_open", { caminho: "/x/boleto.pdf" }));
  });

  it("mostra a economia de pagar dentro do desconto vigente", () => {
    renderCard(
      criarConta({
        entidadeNome: "Clube Exemplo",
        vencimento: "2099-05-15",
        valorFinal: 200_00,
        faixas: [
          { ate: "2099-05-09", valorCentavos: 190_00, tipo: "desconto" },
          { ate: "2099-05-15", valorCentavos: 200_00, tipo: "normal" },
        ],
      }),
    );
    expect(screen.getByText(/até 09\/05/)).toHaveTextContent("10,00");
    expect(screen.getByText(/até 09\/05/)).toHaveTextContent("−R$ 10,00");
  });

  it("conta vencida mostra o valor da faixa de encargo, não o valor do boleto", () => {
    renderCard(
      criarConta({
        vencimento: "2020-01-10",
        valorFinal: 100_00,
        faixas: [
          { ate: "2020-01-10", valorCentavos: 100_00, tipo: "normal" },
          { ate: null, valorCentavos: 130_16, tipo: "encargo" },
        ],
      }),
    );
    expect(screen.getByText(/130,16/)).toBeInTheDocument();
    expect(screen.queryByText(/100,00/)).not.toBeInTheDocument();
  });

  it("valor digitado à mão vence o desconto vigente", () => {
    renderCard(
      criarConta({
        vencimento: "2099-05-15",
        valorFinal: 200_00,
        valorManual: true,
        faixas: [
          { ate: "2099-05-09", valorCentavos: 150_00, tipo: "desconto" },
          { ate: "2099-05-15", valorCentavos: 200_00, tipo: "normal" },
        ],
      }),
    );
    // O texto de economia usa a faixa (R$ 50,00); o valor grande é o digitado.
    expect(screen.getByText(/200,00/)).toBeInTheDocument();
    expect(screen.queryByText(/^R\$\s?150,00$/)).not.toBeInTheDocument();
  });

  describe("feedback e foco", () => {
    const comPdf = {
      arquivos: [
        { caminho: "/x/boleto.pdf", nomeArquivo: "boleto.pdf", nomeExibicao: "boleto", tipo: "documento" as const, tamanho: 1, valorExtraidoCentavos: 150_00, confianca: "alta" as const, vencimento: "2026-09-25", pdfComSenha: false },
      ],
    };

    it("marcar como paga confirma com Desfazer por 5 s, que volta a conta para a pagar", async () => {
      invokeCommandMock.mockResolvedValue(undefined);
      renderCard(criarConta());
      fireEvent.click(screen.getByRole("button", { name: PAGAR }));
      await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
      const [mensagem, opcoes] = vi.mocked(toast.success).mock.calls[0] as unknown as [
        string,
        { duration: number; action: { onClick: () => void } },
      ];
      expect(mensagem).toBe("Água marcada como paga.");
      expect(opcoes.duration).toBe(5000);
      opcoes.action.onClick();
      await waitFor(() =>
        expect(invokeCommandMock).toHaveBeenCalledWith("data_save", { id: "agua|2026-09", patch: { status: "" } }),
      );
    });

    it("falha ao abrir o PDF devolvida como ok:false vira toast de erro", async () => {
      invokeCommandMock.mockResolvedValue({ ok: false, erro: "Arquivo não encontrado." });
      renderCard(criarConta(comPdf));
      fireEvent.click(screen.getByRole("button", { name: /Abrir PDF de Água/ }));
      await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("file_open", { caminho: "/x/boleto.pdf" }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Arquivo não encontrado."));
    });

    it("nenhuma tecla solta dispara ação", () => {
      renderCard(criarConta(comPdf));
      fireEvent.keyDown(window, { key: "p" });
      fireEvent.keyDown(window, { key: "a" });
      fireEvent.keyDown(window, { key: "z", ctrlKey: true });
      expect(invokeCommandMock).not.toHaveBeenCalled();
    });

    it("durante a gravação o botão segue focável (aria-disabled) e ignora clique duplo", async () => {
      invokeCommandMock.mockReturnValue(new Promise(() => {}));
      renderCard(criarConta());
      const botao = screen.getByRole("button", { name: PAGAR });
      botao.focus();
      fireEvent.click(botao);
      await waitFor(() => expect(botao).toHaveAttribute("aria-disabled", "true"));
      expect(botao).not.toBeDisabled();
      expect(document.activeElement).toBe(botao);
      fireEvent.click(botao);
      expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    });

    it("dois Enter antes do próximo render gravam a conta uma vez só", async () => {
      invokeCommandMock.mockReturnValue(new Promise(() => {}));
      renderCard(criarConta());
      const botao = screen.getByRole("button", { name: PAGAR });
      // Os dois cliques no mesmo `act`: o `isPending` ainda não mudou quando chega o segundo.
      act(() => {
        botao.click();
        botao.click();
      });
      await waitFor(() => expect(botao).toHaveAttribute("aria-disabled", "true"));
      await act(() => new Promise((r) => setTimeout(r, 0)));
      expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    });

    it("nenhum kbd na tela e atalho Enter fica em aria-keyshortcuts no Pagar", () => {
      const { container } = renderCard(criarConta(comPdf));
      expect(screen.getByRole("button", { name: PAGAR })).toHaveAttribute("aria-keyshortcuts", "Enter");
      expect(container.querySelectorAll("kbd")).toHaveLength(0);
    });

    // B-VG-1 (varredura 03/11): o `key` que refaz a animação remontava o cartão e o foco caía no body.
    it("depois de marcar, o foco fica em Marcar como paga da conta seguinte e o Enter paga de novo", async () => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      invokeCommandMock.mockResolvedValue(undefined);
      const usuario = userEvent.setup();
      const card = (conta: ContaSaida) => (
        <QueryClientProvider client={queryClient}>
          <ProximaAcaoCard conta={conta} hoje={HOJE} />
        </QueryClientProvider>
      );
      const { rerender } = render(card(criarConta()));
      await usuario.click(screen.getByRole("button", { name: PAGAR }));
      rerender(card(criarConta({ id: "luz|2026-09", entidadeChave: "luz", entidadeNome: "Luz" })));
      await waitFor(() => expect(screen.getByRole("button", { name: PAGAR })).toHaveFocus());
      await waitFor(() => expect(screen.getByRole("button", { name: PAGAR })).not.toHaveAttribute("aria-disabled", "true"));
      await usuario.keyboard("{Enter}");
      await waitFor(() =>
        expect(invokeCommandMock).toHaveBeenCalledWith("data_save", { id: "luz|2026-09", patch: { status: "pago" } }),
      );
    });

    it("depois de Pular por agora, o foco fica em Marcar como paga da conta seguinte", async () => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const usuario = userEvent.setup();
      const card = (conta: ContaSaida) => (
        <QueryClientProvider client={queryClient}>
          <ProximaAcaoCard conta={conta} hoje={HOJE} podePular aoPular={() => {}} />
        </QueryClientProvider>
      );
      const { rerender } = render(card(criarConta()));
      await usuario.click(screen.getByRole("button", { name: /Pular Água por agora/ }));
      rerender(card(criarConta({ id: "luz|2026-09", entidadeChave: "luz", entidadeNome: "Luz" })));
      await waitFor(() => expect(screen.getByRole("button", { name: PAGAR })).toHaveFocus());
    });

    // B-VG-4 (varredura 03/11): o Desfazer usava o mesmo useMutation e calava os avisos da marcação em voo.
    it("falha ao marcar A aparece mesmo se o Desfazer de outra conta rodar durante a gravação", async () => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      let rejeitarA: (erro: string) => void = () => {};
      invokeCommandMock
        .mockResolvedValueOnce(undefined)
        .mockReturnValueOnce(new Promise((_, rejeitar) => (rejeitarA = rejeitar)))
        .mockResolvedValueOnce(undefined);
      const card = (conta: ContaSaida) => (
        <QueryClientProvider client={queryClient}>
          <ProximaAcaoCard conta={conta} hoje={HOJE} />
        </QueryClientProvider>
      );
      const { rerender } = render(card(criarConta()));
      fireEvent.click(screen.getByRole("button", { name: PAGAR }));
      await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
      const [, opcoes] = vi.mocked(toast.success).mock.calls[0] as unknown as [string, { action: { onClick: () => void } }];

      rerender(card(criarConta({ id: "luz|2026-09", entidadeChave: "luz", entidadeNome: "Luz" })));
      await waitFor(() => expect(screen.getByRole("button", { name: PAGAR })).not.toHaveAttribute("aria-disabled", "true"));
      fireEvent.click(screen.getByRole("button", { name: PAGAR }));
      await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledTimes(2));
      opcoes.action.onClick();
      await waitFor(() =>
        expect(invokeCommandMock).toHaveBeenLastCalledWith("data_save", { id: "agua|2026-09", patch: { status: "" } }),
      );
      rejeitarA("banco ocupado");
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Não foi possível marcar como paga: banco ocupado"));
    });

    // decisão D-VG-7 de 03/11: o «Marcar como paga» diz qual conta e quanto, e a troca de conta é anunciada.
    it("o botão Marcar como paga é descrito pelo nome e pelo valor da conta da vez", () => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const card = (conta: ContaSaida) => (
        <QueryClientProvider client={queryClient}>
          <ProximaAcaoCard conta={conta} hoje={HOJE} />
        </QueryClientProvider>
      );
      const { rerender } = render(card(criarConta()));
      expect(screen.getByRole("button", { name: PAGAR })).toHaveAccessibleDescription(/Água.*150,00/);
      rerender(
        card(criarConta({ id: "energia|2026-09", entidadeChave: "energia", entidadeNome: "Energia", valorFinal: 312_47 })),
      );
      expect(screen.getByRole("button", { name: PAGAR })).toHaveAccessibleDescription(/Energia.*312,47/);
    });

    it("conta nova que chega sem ação de quem usa não rouba o foco de outro lugar", async () => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const card = (conta: ContaSaida) => (
        <QueryClientProvider client={queryClient}>
          <button type="button">Fora</button>
          <ProximaAcaoCard conta={conta} hoje={HOJE} />
        </QueryClientProvider>
      );
      const { rerender } = render(card(criarConta()));
      screen.getByRole("button", { name: "Fora" }).focus();
      rerender(card(criarConta({ id: "luz|2026-09", entidadeChave: "luz", entidadeNome: "Luz" })));
      await new Promise((r) => setTimeout(r, 0));
      expect(screen.getByRole("button", { name: "Fora" })).toHaveFocus();
    });

    // decisão D-VG-8 de 03/11: sem conta a pagar, o foco fica no «Nada para pagar agora», visível e com saída.
    it("quando a última pendente some, o foco vai para «Nada para pagar agora»", async () => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      invokeCommandMock.mockResolvedValue(undefined);
      const usuario = userEvent.setup();
      const card = (conta: ContaSaida | null) => (
        <MemoryRouter>
          <QueryClientProvider client={queryClient}>
            <ProximaAcaoCard conta={conta} hoje={HOJE} totalDoMes={6} nomeMes="Setembro" />
          </QueryClientProvider>
        </MemoryRouter>
      );
      const { rerender } = render(card(criarConta()));
      await usuario.click(screen.getByRole("button", { name: PAGAR }));
      rerender(card(null));
      await waitFor(() => expect(screen.getByRole("heading", { name: "Nada para pagar agora" })).toHaveFocus());
      expect(screen.getByRole("link", { name: "Ver todas no Extrato" })).toHaveAttribute("href", "/extrato");
    });
  });
});
