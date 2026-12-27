import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { desfazerUltima, limparDesfazerPendente } from "@/lib/desfazerProtecao";
import { criarQueryClient } from "@/lib/queryClient";
import type { CandidatoRendaExtra } from "@/types/rendaExtra";
import { ItemReceitaAConfirmar } from "./ItemReceitaAConfirmar";

const { mutateAsyncMock, avisarGravadoMock } = vi.hoisted(() => ({
  mutateAsyncMock: vi.fn(),
  avisarGravadoMock: vi.fn(),
}));
vi.mock("@/hooks/useRendaExtra", () => ({
  useDecidirCandidato: () => ({
    mutateAsync: mutateAsyncMock,
  }),
}));
vi.mock("@/lib/feedback", () => ({
  avisarErro: vi.fn(),
  avisarGravado: avisarGravadoMock,
}));
vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    dismiss: vi.fn(),
  },
}));

describe("ItemReceitaAConfirmar", () => {
  beforeEach(() => {
    limparDesfazerPendente();
    mutateAsyncMock.mockReset();
    avisarGravadoMock.mockReset();
  });

  afterEach(() => {
    limparDesfazerPendente();
  });

  const candidatoPadrao: CandidatoRendaExtra = {
    id: 1,
    ano: "2026",
    mes: "11",
    valorCentavos: 15000,
    descricao: "Pix recebido",
    motivo: "recebido",
    arquivo: "pix.pdf",
  };

  it("motivo leitura_incerta mostra o aviso de pouca certeza", () => {
    const queryClient = criarQueryClient();
    const candidato: CandidatoRendaExtra = {
      ...candidatoPadrao,
      motivo: "leitura_incerta",
      arquivo: "pix-incerto.pdf",
    };

    render(
      <QueryClientProvider client={queryClient}>
        <ItemReceitaAConfirmar candidato={candidato} />
      </QueryClientProvider>,
    );

    expect(
      screen.getByText("O valor foi lido com pouca certeza. Confira antes de somar."),
    ).toBeInTheDocument();
  });

  it("semMoldura tira a borda do cartão e mantém os botões", () => {
    const queryClient = criarQueryClient();
    const { container, rerender } = render(
      <QueryClientProvider client={queryClient}>
        <ItemReceitaAConfirmar candidato={candidatoPadrao} semMoldura />
      </QueryClientProvider>,
    );

    const raizSemMoldura = container.firstElementChild;
    expect(raizSemMoldura).not.toHaveClass("rounded-card");
    expect(raizSemMoldura).not.toHaveClass("bg-surface");
    expect(screen.getByRole("button", { name: /^Somar à receita/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Não é receita/ })).toBeInTheDocument();

    rerender(
      <QueryClientProvider client={queryClient}>
        <ItemReceitaAConfirmar candidato={candidatoPadrao} />
      </QueryClientProvider>,
    );

    const raizPadrao = container.firstElementChild;
    expect(raizPadrao).toHaveClass("rounded-card");
    expect(raizPadrao).toHaveClass("border");
  });

  it("segundo clique em Não é receita depois do sucesso não chama o backend de novo", async () => {
    const user = userEvent.setup();
    mutateAsyncMock.mockResolvedValue(null);
    const queryClient = criarQueryClient();

    render(
      <QueryClientProvider client={queryClient}>
        <ItemReceitaAConfirmar candidato={candidatoPadrao} />
      </QueryClientProvider>,
    );

    const btnRecusar = screen.getByRole("button", { name: /^Não é receita/ });
    await user.click(btnRecusar);
    await waitFor(() => expect(mutateAsyncMock).toHaveBeenCalledTimes(1));

    await user.click(btnRecusar);
    expect(mutateAsyncMock).toHaveBeenCalledTimes(1);
    expect(btnRecusar).toHaveAttribute("aria-disabled", "true");
  });

  it("erro ao somar destrava os dois botões", async () => {
    const user = userEvent.setup();
    let rejeitar: (e: unknown) => void = () => {};
    mutateAsyncMock.mockReturnValue(
      new Promise((_, rej) => {
        rejeitar = rej;
      }),
    );
    const queryClient = criarQueryClient();

    render(
      <QueryClientProvider client={queryClient}>
        <ItemReceitaAConfirmar candidato={candidatoPadrao} />
      </QueryClientProvider>,
    );

    const btnSomar = screen.getByRole("button", { name: /^Somar à receita/ });
    const btnRecusar = screen.getByRole("button", { name: /^Não é receita/ });

    await user.click(btnSomar);
    expect(btnSomar).toHaveAttribute("aria-disabled", "true");
    expect(btnRecusar).toHaveAttribute("aria-disabled", "true");

    rejeitar(new Error("erro de rede"));

    await waitFor(() => {
      expect(btnSomar).not.toHaveAttribute("aria-disabled");
      expect(btnRecusar).not.toHaveAttribute("aria-disabled");
    });
  });

  it("enquanto a decisão está em andamento os dois botões ficam desabilitados", async () => {
    const user = userEvent.setup();
    let liberar: (v: unknown) => void = () => {};
    mutateAsyncMock.mockReturnValue(
      new Promise((res) => {
        liberar = res;
      }),
    );
    const queryClient = criarQueryClient();

    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <ItemReceitaAConfirmar candidato={candidatoPadrao} />
      </QueryClientProvider>,
    );

    const btnSomar = screen.getByRole("button", { name: /^Somar à receita/ });
    const btnRecusar = screen.getByRole("button", { name: /^Não é receita/ });

    await user.click(btnSomar);

    expect(btnSomar).toHaveAttribute("aria-disabled", "true");
    expect(btnRecusar).toHaveAttribute("aria-disabled", "true");
    expect(container.firstChild).toHaveAttribute("aria-busy", "true");

    liberar(null);
  });

  it("durante a decisão os botões ficam com aria-disabled e o foco continua no botão clicado", async () => {
    const user = userEvent.setup();
    let liberar: (v: unknown) => void = () => {};
    mutateAsyncMock.mockReturnValue(
      new Promise((res) => {
        liberar = res;
      }),
    );
    const queryClient = criarQueryClient();

    render(
      <QueryClientProvider client={queryClient}>
        <ItemReceitaAConfirmar candidato={candidatoPadrao} />
      </QueryClientProvider>,
    );

    const btnSomar = screen.getByRole("button", { name: /^Somar à receita/ });
    const btnRecusar = screen.getByRole("button", { name: /^Não é receita/ });

    await user.click(btnSomar);

    expect(btnSomar).toHaveAttribute("aria-disabled", "true");
    expect(btnRecusar).toHaveAttribute("aria-disabled", "true");
    expect(btnSomar).not.toHaveAttribute("disabled");
    expect(btnRecusar).not.toHaveAttribute("disabled");
    expect(btnSomar).toHaveFocus();

    liberar(null);
  });

  it("somar com sucesso avisa com o nome do arquivo", async () => {
    const user = userEvent.setup();
    mutateAsyncMock.mockResolvedValue(null);
    const queryClient = criarQueryClient();

    render(
      <QueryClientProvider client={queryClient}>
        <ItemReceitaAConfirmar candidato={candidatoPadrao} />
      </QueryClientProvider>,
    );

    const btnSomar = screen.getByRole("button", { name: /^Somar à receita/ });
    await user.click(btnSomar);

    await waitFor(() => {
      expect(avisarGravadoMock).toHaveBeenCalledWith("Receita «pix.pdf» somada.");
    });
  });

  it("valor vazio marca o campo como inválido e leva o foco a ele", async () => {
    const user = userEvent.setup();
    const queryClient = criarQueryClient();
    const candidato: CandidatoRendaExtra = {
      ...candidatoPadrao,
      valorCentavos: null,
    };

    render(
      <QueryClientProvider client={queryClient}>
        <ItemReceitaAConfirmar candidato={candidato} />
      </QueryClientProvider>,
    );

    const btnSomar = screen.getByRole("button", { name: /^Somar à receita/ });
    await user.click(btnSomar);

    const campoValor = screen.getByLabelText("Valor");
    expect(campoValor).toHaveAttribute("aria-invalid", "true");
    expect(campoValor).toHaveAccessibleDescription("Informe o valor.");
    expect(campoValor).toHaveFocus();
  });

  it("Enter no campo Valor soma a receita", async () => {
    const user = userEvent.setup();
    mutateAsyncMock.mockResolvedValue(null);
    const queryClient = criarQueryClient();

    render(
      <QueryClientProvider client={queryClient}>
        <ItemReceitaAConfirmar candidato={candidatoPadrao} />
      </QueryClientProvider>,
    );

    const campoValor = screen.getByLabelText("Valor");
    await user.type(campoValor, "{Enter}");

    expect(mutateAsyncMock).toHaveBeenCalledWith({
      id: 1,
      decisao: "somar",
      valorCentavos: 15000,
    });
  });

  it("Enter no campo Valor vazio mostra o erro e não chama o backend", async () => {
    const user = userEvent.setup();
    const queryClient = criarQueryClient();
    const candidato: CandidatoRendaExtra = {
      ...candidatoPadrao,
      valorCentavos: null,
    };

    render(
      <QueryClientProvider client={queryClient}>
        <ItemReceitaAConfirmar candidato={candidato} />
      </QueryClientProvider>,
    );

    const campoValor = screen.getByLabelText("Valor");
    await user.type(campoValor, "{Enter}");

    expect(campoValor).toHaveAttribute("aria-invalid", "true");
    expect(campoValor).toHaveAccessibleDescription("Informe o valor.");
    expect(campoValor).toHaveFocus();
    expect(mutateAsyncMock).not.toHaveBeenCalled();
  });

  it("motivo desconhecido mostra o texto padrão", () => {
    const queryClient = criarQueryClient();
    const candidato: CandidatoRendaExtra = {
      ...candidatoPadrao,
      motivo: "motivo_inexistente" as never,
    };

    render(
      <QueryClientProvider client={queryClient}>
        <ItemReceitaAConfirmar candidato={candidato} />
      </QueryClientProvider>,
    );

    expect(screen.getByText("Confira antes de somar.")).toBeInTheDocument();
  });

  it("recusar A e depois B deixa os dois desfazíveis", async () => {
    const user = userEvent.setup();
    mutateAsyncMock.mockResolvedValue(null);
    const queryClient = criarQueryClient();

    const candidatoA: CandidatoRendaExtra = {
      ...candidatoPadrao,
      id: 1,
      arquivo: "candidato-a.pdf",
    };
    const candidatoB: CandidatoRendaExtra = {
      ...candidatoPadrao,
      id: 2,
      arquivo: "candidato-b.pdf",
    };

    const { unmount } = render(
      <QueryClientProvider client={queryClient}>
        <ItemReceitaAConfirmar candidato={candidatoA} />
      </QueryClientProvider>,
    );

    const btnRecusarA = screen.getByRole("button", { name: /^Não é receita/ });
    await user.click(btnRecusarA);
    await waitFor(() => {
      expect(mutateAsyncMock).toHaveBeenCalledWith({ id: 1, decisao: "recusar" });
    });

    unmount();

    render(
      <QueryClientProvider client={queryClient}>
        <ItemReceitaAConfirmar candidato={candidatoB} />
      </QueryClientProvider>,
    );

    const btnRecusarB = screen.getByRole("button", { name: /^Não é receita/ });
    await user.click(btnRecusarB);
    await waitFor(() => {
      expect(mutateAsyncMock).toHaveBeenCalledWith({ id: 2, decisao: "recusar" });
    });

    // Desfaz o último (B)
    expect(desfazerUltima()).toBe(true);
    await waitFor(() => {
      expect(mutateAsyncMock).toHaveBeenCalledWith({ id: 2, decisao: "reabrir" });
    });

    // Desfaz o anterior (A)
    expect(desfazerUltima()).toBe(true);
    await waitFor(() => {
      expect(mutateAsyncMock).toHaveBeenCalledWith({ id: 1, decisao: "reabrir" });
    });
  });
});
