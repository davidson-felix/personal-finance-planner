import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { PendenciaIncompleto, PendenciaSemVinculo, StatusB3 } from "@/types/domain";
import { PendenciasB3 } from "./PendenciasB3";
import { useCtrlZDesfazer, oferecerDesfazer } from "@/lib/desfazerProtecao";

const { invokeCommandMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
}));

vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn(),
    error: vi.fn(),
  },
}));

function WrapperComCtrlZ({ children }: { children: ReactNode }) {
  useCtrlZDesfazer();
  return <>{children}</>;
}

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return (
    <QueryClientProvider client={queryClient}>
      <WrapperComCtrlZ>{children}</WrapperComCtrlZ>
    </QueryClientProvider>
  );
}

const statusVazio: StatusB3 = {
  pastaConfigurada: true,
  ultimaImportacao: null,
  avisoMensal: false,
  semVinculo: [],
  incompletos: [],
  rendaFixaAberta: [],
};

const pendenciaIpca: PendenciaSemVinculo = {
  ativoChave: "TESOURO IPCA+ 2050",
  produtoB3: "Tesouro IPCA+ 2050",
  classeB3: "tesouro",
  quantidadeMicros: 2_500_000,
  custoCentavos: 27_785,
  sugestoes: [{ id: "id-1", ticker: "Tesouro IPCA+ 2050" }],
};

const incompletoSelic: PendenciaIncompleto = {
  ativoChave: "TESOURO SELIC 2029",
  ativoId: "id-selic",
  ticker: "Tesouro Selic 2029",
  faltaMicros: 500_000,
  desde: "2026-05-10",
};

describe("PendenciasB3", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
  });

  it("some quando não há pendência", () => {
    render(<PendenciasB3 status={statusVazio} />, { wrapper });
    expect(screen.queryByRole("region", { name: "Pendências da B3" })).not.toBeInTheDocument();
  });

  it("sem vínculo: escolher um ativo grava e oferece desfazer", async () => {
    invokeCommandMock.mockResolvedValue({ ...statusVazio, semVinculo: [] });
    render(<PendenciasB3 status={{ ...statusVazio, semVinculo: [pendenciaIpca] }} />, { wrapper });
    expect(screen.getByText(/Achei Tesouro IPCA\+ 2050 na B3/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("É qual destes?"), { target: { value: "id-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Ligar" }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_vincular_b3", {
        ativoChave: "TESOURO IPCA+ 2050",
        ativoId: "id-1",
      }),
    );
    expect(toast.success).toHaveBeenCalledWith(
      "Ligado",
      expect.objectContaining({ action: expect.anything(), duration: 5000 }),
    );
  });

  it("Desfazer do toast que falha no Rust avisa o erro em vez de sumir calado", async () => {
    invokeCommandMock.mockImplementation((comando: string) =>
      comando === "portfolio_desvincular_b3"
        ? Promise.reject(new Error("falhou"))
        : Promise.resolve({ ...statusVazio, semVinculo: [] }),
    );
    render(<PendenciasB3 status={{ ...statusVazio, semVinculo: [pendenciaIpca] }} />, { wrapper });
    fireEvent.change(screen.getByLabelText("É qual destes?"), { target: { value: "id-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Ligar" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const opcoes = vi.mocked(toast.success).mock.calls[0][1] as unknown as { action: { onClick: () => void } };
    opcoes.action.onClick();
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_desvincular_b3", { ativoChave: "TESOURO IPCA+ 2050" }),
    );
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
  });

  it("Ctrl+Z com o foco num campo de texto depois de Ligar não desvincula", async () => {
    invokeCommandMock.mockResolvedValue({ ...statusVazio, semVinculo: [] });
    render(
      <PendenciasB3
        status={{ ...statusVazio, semVinculo: [pendenciaIpca], incompletos: [incompletoSelic] }}
      />,
      { wrapper },
    );
    fireEvent.change(screen.getByLabelText("É qual destes?"), { target: { value: "id-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Ligar" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const campoQtd = screen.getByLabelText("Quantidade");
    campoQtd.focus();
    fireEvent.keyDown(campoQtd, { key: "z", ctrlKey: true });
    await new Promise((r) => setTimeout(r, 50));
    expect(invokeCommandMock).not.toHaveBeenCalledWith("portfolio_desvincular_b3", expect.anything());
  });

  it("um Ctrl+Z desfaz só a última ação", async () => {
    invokeCommandMock.mockResolvedValue({ ...statusVazio, semVinculo: [] });
    const acaoRemocao = vi.fn();
    oferecerDesfazer("Ativo removido.", acaoRemocao);

    render(<PendenciasB3 status={{ ...statusVazio, semVinculo: [pendenciaIpca] }} />, { wrapper });
    fireEvent.change(screen.getByLabelText("É qual destes?"), { target: { value: "id-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Ligar" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());

    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_desvincular_b3", {
        ativoChave: "TESOURO IPCA+ 2050",
      }),
    );
    expect(acaoRemocao).not.toHaveBeenCalled();
  });

  it("Ctrl+Z dentro de 5 s que falha no Rust avisa o erro em vez de sumir calado", async () => {
    invokeCommandMock.mockImplementation((comando: string) =>
      comando === "portfolio_desvincular_b3"
        ? Promise.reject(new Error("falhou"))
        : Promise.resolve({ ...statusVazio, semVinculo: [] }),
    );
    render(<PendenciasB3 status={{ ...statusVazio, semVinculo: [pendenciaIpca] }} />, { wrapper });
    fireEvent.change(screen.getByLabelText("É qual destes?"), { target: { value: "id-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Ligar" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_desvincular_b3", { ativoChave: "TESOURO IPCA+ 2050" }),
    );
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
  });

  it("incompleto: saldo de abertura pede confirmação mostrando o resultado", async () => {
    invokeCommandMock.mockResolvedValue({ ...statusVazio, incompletos: [] });
    render(<PendenciasB3 status={{ ...statusVazio, incompletos: [incompletoSelic] }} />, { wrapper });
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "0,5" } });
    fireEvent.change(screen.getByLabelText("Valor pago"), { target: { value: "450,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar saldo" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Saldo de abertura: 0,5 por R$ 450,00 em 10/05 (preço médio R$ 900,00).");
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "portfolio_abertura_b3",
        expect.objectContaining({ quantidadeMicros: 500000, valorCentavos: 45000 }),
      ),
    );
  });

  it("mostra no máximo 3 itens e 'Ver mais N'", () => {
    const muitos = Array.from({ length: 5 }, (_, i) => ({ ...pendenciaIpca, ativoChave: `K${i}` }));
    render(<PendenciasB3 status={{ ...statusVazio, semVinculo: muitos }} />, { wrapper });
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Ver mais 2" })).toBeInTheDocument();
  });

  // Trava que qualquer pendência isolada (sem vínculo, incompleto ou renda fixa) renderiza a seção.
  it("uma pendência de cada tipo sozinha mostra a seção", () => {
    const { unmount: u1 } = render(
      <PendenciasB3 status={{ ...statusVazio, semVinculo: [pendenciaIpca] }} />,
      { wrapper },
    );
    expect(screen.getByRole("region", { name: "Pendências da B3" })).toBeInTheDocument();
    u1();

    const { unmount: u2 } = render(
      <PendenciasB3 status={{ ...statusVazio, incompletos: [incompletoSelic] }} />,
      { wrapper },
    );
    expect(screen.getByRole("region", { name: "Pendências da B3" })).toBeInTheDocument();
    u2();

    render(
      <PendenciasB3
        status={{
          ...statusVazio,
          rendaFixaAberta: [{ ativoChave: "CDB:X", produtoB3: "CDB - X", custoCentavos: 100000 }],
        }}
      />,
      { wrapper },
    );
    expect(screen.getByRole("region", { name: "Pendências da B3" })).toBeInTheDocument();
  });

  // Trava a ordenação fixa das pendências: sem vínculo primeiro, depois incompletos, depois renda fixa.
  it("várias juntas mantêm a ordem sem vínculo, incompleto, renda fixa", () => {
    render(
      <PendenciasB3
        status={{
          ...statusVazio,
          semVinculo: [pendenciaIpca],
          incompletos: [incompletoSelic],
          rendaFixaAberta: [{ ativoChave: "CDB:X", produtoB3: "CDB - X", custoCentavos: 100000 }],
        }}
      />,
      { wrapper },
    );
    const itens = screen.getAllByRole("listitem");
    expect(itens).toHaveLength(3);
    expect(itens[0]).toHaveTextContent("Achei Tesouro IPCA+ 2050 na B3");
    expect(itens[1]).toHaveTextContent("A B3 mostra saídas de Tesouro Selic 2029 sem as entradas");
    expect(itens[2]).toHaveTextContent("CDB - X");
  });

  // Trava que com exatamente 3 itens o botão 'Ver mais' não aparece e os 3 são exibidos.
  it("exatamente 3 itens não mostram 'Ver mais'", () => {
    const tres = Array.from({ length: 3 }, (_, i) => ({ ...pendenciaIpca, ativoChave: `K${i}` }));
    render(<PendenciasB3 status={{ ...statusVazio, semVinculo: tres }} />, { wrapper });
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.queryByRole("button", { name: /Ver mais/ })).not.toBeInTheDocument();
  });

  // Trava a expansão e o recolhimento da lista de pendências além de 3 itens.
  it("'Ver mais N' abre todos e o botão vira 'Ver menos', que volta a 3", () => {
    const cinco = Array.from({ length: 5 }, (_, i) => ({ ...pendenciaIpca, ativoChave: `K${i}` }));
    render(<PendenciasB3 status={{ ...statusVazio, semVinculo: cinco }} />, { wrapper });
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Ver mais 2" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: "Ver menos" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Ver mais 2" })).toBeInTheDocument();
  });

  // Trava que múltiplos títulos de renda fixa abertos são exibidos em lista com seus valores.
  it("renda fixa com 2 ou mais mostra todos os títulos e custos", () => {
    render(
      <PendenciasB3
        status={{
          ...statusVazio,
          rendaFixaAberta: [
            { ativoChave: "CDB:1", produtoB3: "CDB 1", custoCentavos: 100000 },
            { ativoChave: "CDB:2", produtoB3: "CDB 2", custoCentavos: 200000 },
          ],
        }}
      />,
      { wrapper },
    );
    expect(screen.getByText("CDB 1")).toBeInTheDocument();
    expect(screen.getByText("R$ 1.000,00")).toBeInTheDocument();
    expect(screen.getByText("CDB 2")).toBeInTheDocument();
    expect(screen.getByText("R$ 2.000,00")).toBeInTheDocument();
  });

  // Trava o tratamento de erro ao vincular: exibe toast.error, zera emVoo e permite nova tentativa.
  it("Ligar com erro do Rust exibe toast.error, nenhum toast.success e permite tentar de novo", async () => {
    invokeCommandMock.mockRejectedValueOnce(new Error("falha no backend"));
    render(<PendenciasB3 status={{ ...statusVazio, semVinculo: [pendenciaIpca] }} />, { wrapper });
    fireEvent.change(screen.getByLabelText("É qual destes?"), { target: { value: "id-1" } });
    const botaoLigar = screen.getByRole("button", { name: "Ligar" });
    fireEvent.click(botaoLigar);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Não foi possível ligar. Confira a conexão e tente de novo.", expect.objectContaining({ duration: Infinity, closeButton: true })),
    );
    expect(toast.success).not.toHaveBeenCalled();

    invokeCommandMock.mockResolvedValueOnce({ ...statusVazio, semVinculo: [] });
    fireEvent.click(botaoLigar);

    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledTimes(2));
  });

  // Trava a guarda síncrona contra clique duplo no botão Ligar.
  it("clique duplo em Ligar chama o Rust uma única vez", async () => {
    invokeCommandMock.mockResolvedValue({ ...statusVazio, semVinculo: [] });
    render(<PendenciasB3 status={{ ...statusVazio, semVinculo: [pendenciaIpca] }} />, { wrapper });
    fireEvent.change(screen.getByLabelText("É qual destes?"), { target: { value: "id-1" } });
    const botaoLigar = screen.getByRole("button", { name: "Ligar" });
    fireEvent.click(botaoLigar);
    fireEvent.click(botaoLigar);

    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledTimes(1));
  });

  // Trava o envio de ativoId nulo ao escolher ignorar o ativo na Carteira.
  it("escolher 'Não mostrar na Carteira' manda ativoId como null", async () => {
    invokeCommandMock.mockResolvedValue({ ...statusVazio, semVinculo: [] });
    render(<PendenciasB3 status={{ ...statusVazio, semVinculo: [pendenciaIpca] }} />, { wrapper });
    fireEvent.change(screen.getByLabelText("É qual destes?"), { target: { value: "__ignorar__" } });
    fireEvent.click(screen.getByRole("button", { name: "Ocultar" }));

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_vincular_b3", {
        ativoChave: "TESOURO IPCA+ 2050",
        ativoId: null,
      }),
    );
  });

  // Trava que a opção 'Cadastrar novo' abre o diálogo de criação sem chamar o comando de vincular.
  it("escolher 'Cadastrar novo' e clicar em Cadastrar abre o NovoAtivoDialog e não chama vincular", () => {
    render(<PendenciasB3 status={{ ...statusVazio, semVinculo: [pendenciaIpca] }} />, { wrapper });
    fireEvent.change(screen.getByLabelText("É qual destes?"), { target: { value: "__novo__" } });
    fireEvent.click(screen.getByRole("button", { name: "Cadastrar" }));

    expect(screen.getByRole("heading", { name: "Novo ativo" })).toBeInTheDocument();
    expect(invokeCommandMock).not.toHaveBeenCalledWith("portfolio_vincular_b3", expect.anything());
  });

  it("escolher 'Cadastrar novo' para FII infere tipoInicial fii (B-CAR-8)", () => {
    const pendenciaFii: PendenciaSemVinculo = {
      ativoChave: "HGLG11",
      produtoB3: "CSHG Logística FII (HGLG11)",
      classeB3: "fii",
      quantidadeMicros: 10_000_000,
      custoCentavos: 160_000,
      sugestoes: [],
    };
    render(<PendenciasB3 status={{ ...statusVazio, semVinculo: [pendenciaFii] }} />, { wrapper });
    fireEvent.change(screen.getByLabelText("É qual destes?"), { target: { value: "__novo__" } });
    fireEvent.click(screen.getByRole("button", { name: "Cadastrar" }));

    expect(screen.getByRole("heading", { name: "Novo ativo" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Tipo" })).toHaveTextContent("FII");
  });

  it("rótulo do botão muda com a escolha: ticker é Ligar, Cadastrar novo é Cadastrar, Não mostrar é Ocultar", () => {
    render(<PendenciasB3 status={{ ...statusVazio, semVinculo: [pendenciaIpca] }} />, { wrapper });
    expect(screen.getByRole("button", { name: "Ligar" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("É qual destes?"), { target: { value: "__novo__" } });
    expect(screen.getByRole("button", { name: "Cadastrar" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("É qual destes?"), { target: { value: "__ignorar__" } });
    expect(screen.getByRole("button", { name: "Ocultar" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("É qual destes?"), { target: { value: "id-1" } });
    expect(screen.getByRole("button", { name: "Ligar" })).toBeInTheDocument();
  });

  // Trava o caso feliz do Desfazer no toast de sucesso ao vincular pendência.
  it("Desfazer do toast de sucesso chama portfolio_desvincular_b3 com ativoChave", async () => {
    invokeCommandMock.mockResolvedValue({ ...statusVazio, semVinculo: [] });
    render(<PendenciasB3 status={{ ...statusVazio, semVinculo: [pendenciaIpca] }} />, { wrapper });
    fireEvent.change(screen.getByLabelText("É qual destes?"), { target: { value: "id-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Ligar" }));

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const chamadas = vi.mocked(toast.success).mock.calls;
    const opcoes = chamadas[0][1] as unknown as { action: { onClick: () => void } };
    opcoes.action.onClick();

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_desvincular_b3", {
        ativoChave: "TESOURO IPCA+ 2050",
      }),
    );
  });

  // Trava o atalho Ctrl+Z para desfazer o vínculo dentro de 5 s uma única vez.
  it("Ctrl+Z dentro de 5 s desfaz uma única vez", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      invokeCommandMock.mockResolvedValue({ ...statusVazio, semVinculo: [] });
      render(<PendenciasB3 status={{ ...statusVazio, semVinculo: [pendenciaIpca] }} />, { wrapper });
      fireEvent.change(screen.getByLabelText("É qual destes?"), { target: { value: "id-1" } });
      fireEvent.click(screen.getByRole("button", { name: "Ligar" }));

      await waitFor(() => expect(toast.success).toHaveBeenCalled());
      expect(invokeCommandMock).toHaveBeenCalledTimes(1);

      fireEvent.keyDown(window, { key: "z", ctrlKey: true });
      await vi.advanceTimersByTimeAsync(50);
      await waitFor(() =>
        expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_desvincular_b3", {
          ativoChave: "TESOURO IPCA+ 2050",
        }),
      );
      expect(invokeCommandMock).toHaveBeenCalledTimes(2);

      fireEvent.keyDown(window, { key: "z", ctrlKey: true });
      await vi.advanceTimersByTimeAsync(50);
      expect(invokeCommandMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  // Trava que após a janela de 5 s o atalho Ctrl+Z expira e não chama desvincular.
  it("Ctrl+Z após 5 s não chama desvincular", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      invokeCommandMock.mockResolvedValue({ ...statusVazio, semVinculo: [] });
      render(<PendenciasB3 status={{ ...statusVazio, semVinculo: [pendenciaIpca] }} />, { wrapper });
      fireEvent.change(screen.getByLabelText("É qual destes?"), { target: { value: "id-1" } });
      fireEvent.click(screen.getByRole("button", { name: "Ligar" }));

      await waitFor(() => expect(toast.success).toHaveBeenCalled());
      expect(invokeCommandMock).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(5001);

      fireEvent.keyDown(window, { key: "z", ctrlKey: true });
      await vi.advanceTimersByTimeAsync(50);
      expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // Trava que entradas inválidas em quantidade ou valor não abrem o diálogo nem acionam o backend.
  it("quantidade ou valor inválidos não abrem confirmação e não chamam o Rust", () => {
    render(<PendenciasB3 status={{ ...statusVazio, incompletos: [incompletoSelic] }} />, { wrapper });
    const botaoSalvar = screen.getByRole("button", { name: "Salvar saldo" });
    const inputQtd = screen.getByLabelText("Quantidade");
    const inputValor = screen.getByLabelText("Valor pago");

    // Ambos vazios
    fireEvent.click(botaoSalvar);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(invokeCommandMock).not.toHaveBeenCalled();

    // Quantidade com texto inválido
    fireEvent.change(inputQtd, { target: { value: "abc" } });
    fireEvent.change(inputValor, { target: { value: "100" } });
    fireEvent.click(botaoSalvar);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(invokeCommandMock).not.toHaveBeenCalled();

    // Quantidade zero
    fireEvent.change(inputQtd, { target: { value: "0" } });
    fireEvent.click(botaoSalvar);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(invokeCommandMock).not.toHaveBeenCalled();

    // Quantidade negativa
    fireEvent.change(inputQtd, { target: { value: "-1" } });
    fireEvent.click(botaoSalvar);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(invokeCommandMock).not.toHaveBeenCalled();

    // Quantidade válida, mas valor inválido (zero)
    fireEvent.change(inputQtd, { target: { value: "10" } });
    fireEvent.change(inputValor, { target: { value: "0" } });
    fireEvent.click(botaoSalvar);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(invokeCommandMock).not.toHaveBeenCalled();

    // Quantidade válida, mas valor negativo
    fireEvent.change(inputValor, { target: { value: "-100" } });
    fireEvent.click(botaoSalvar);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(invokeCommandMock).not.toHaveBeenCalled();

    // Quantidade válida, mas valor texto
    fireEvent.change(inputValor, { target: { value: "abc" } });
    fireEvent.click(botaoSalvar);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });

  it("validação de saldo mostra erro e aria-invalid só após a primeira tentativa e some quando válido", () => {
    render(<PendenciasB3 status={{ ...statusVazio, incompletos: [incompletoSelic] }} />, { wrapper });
    const botaoSalvar = screen.getByRole("button", { name: "Salvar saldo" });
    const inputQtd = screen.getByLabelText("Quantidade");
    const inputValor = screen.getByLabelText("Valor pago");

    // Antes da primeira tentativa: nada de erro
    expect(screen.queryByText("Informe a quantidade e o valor pago, maiores que zero.")).not.toBeInTheDocument();
    expect(inputQtd).not.toHaveAttribute("aria-invalid");
    expect(inputValor).not.toHaveAttribute("aria-invalid");
    expect(inputQtd).not.toHaveAttribute("aria-describedby");

    // 1ª tentativa: ambos vazios
    fireEvent.click(botaoSalvar);
    const erro = screen.getByText("Informe a quantidade e o valor pago, maiores que zero.");
    expect(erro).toBeInTheDocument();
    expect(inputQtd).toHaveAttribute("aria-invalid", "true");
    expect(inputValor).toHaveAttribute("aria-invalid", "true");
    expect(inputQtd).toHaveAttribute("aria-describedby", erro.id);
    expect(inputValor).toHaveAttribute("aria-describedby", erro.id);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(invokeCommandMock).not.toHaveBeenCalled();

    // Corrige quantidade: só valor fica inválido
    fireEvent.change(inputQtd, { target: { value: "1,5" } });
    expect(inputQtd).not.toHaveAttribute("aria-invalid");
    expect(inputValor).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Informe a quantidade e o valor pago, maiores que zero.")).toBeInTheDocument();

    // Corrige valor: erro some e campos voltam ao normal
    fireEvent.change(inputValor, { target: { value: "150,00" } });
    expect(screen.queryByText("Informe a quantidade e o valor pago, maiores que zero.")).not.toBeInTheDocument();
    expect(inputQtd).not.toHaveAttribute("aria-invalid");
    expect(inputValor).not.toHaveAttribute("aria-invalid");
    expect(inputQtd).not.toHaveAttribute("aria-describedby");
    expect(inputValor).not.toHaveAttribute("aria-describedby");
  });

  // Trava que valores válidos de saldo abrem o diálogo de confirmação com o título correto.
  it("valores válidos abrem o alertdialog com 'Salvar saldo de abertura'", () => {
    render(<PendenciasB3 status={{ ...statusVazio, incompletos: [incompletoSelic] }} />, { wrapper });
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "1,5" } });
    fireEvent.change(screen.getByLabelText("Valor pago"), { target: { value: "150,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar saldo" }));

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Salvar saldo de abertura" })).toBeInTheDocument();
    expect(screen.getByText("Saldo de abertura: 1,5 por R$ 150,00 em 10/05 (preço médio R$ 100,00).")).toBeInTheDocument();
  });

  // Trava a guarda síncrona contra acionamento duplo em Confirmar no diálogo de confirmação.
  it("duplo acionamento em Confirmar no alertdialog chama portfolio_abertura_b3 uma vez", async () => {
    invokeCommandMock.mockResolvedValue({ ...statusVazio, incompletos: [] });
    render(<PendenciasB3 status={{ ...statusVazio, incompletos: [incompletoSelic] }} />, { wrapper });
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "1,5" } });
    fireEvent.change(screen.getByLabelText("Valor pago"), { target: { value: "150,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar saldo" }));

    const btnConfirmar = screen.getByRole("button", { name: "Confirmar" });
    fireEvent.click(btnConfirmar);
    fireEvent.click(btnConfirmar);

    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledTimes(1));
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "portfolio_abertura_b3",
      expect.objectContaining({
        ativoChave: "TESOURO SELIC 2029",
        quantidadeMicros: 1500000,
        valorCentavos: 15000,
      }),
    );
  });

  // Trava que a tecla Escape fecha o diálogo de confirmação sem acionar o backend.
  it("Esc fecha o alertdialog sem chamar o Rust", () => {
    render(<PendenciasB3 status={{ ...statusVazio, incompletos: [incompletoSelic] }} />, { wrapper });
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "1,5" } });
    fireEvent.change(screen.getByLabelText("Valor pago"), { target: { value: "150,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar saldo" }));

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });

  // Trava que o botão Cancelar fecha o diálogo de confirmação sem acionar o backend.
  it("clicar em 'Cancelar' fecha sem gravar", () => {
    render(<PendenciasB3 status={{ ...statusVazio, incompletos: [incompletoSelic] }} />, { wrapper });
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "1,5" } });
    fireEvent.change(screen.getByLabelText("Valor pago"), { target: { value: "150,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar saldo" }));

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });

  // Trava o comportamento do foco ao fechar o diálogo de confirmação com Escape.
  // Trava que ao fechar com Esc o foco hoje não volta ao botão 'Salvar saldo' (fica no body). Achado em Bloqueios.
  it("foco ao fechar com Esc volta ao botão 'Salvar saldo'", async () => {
    const user = userEvent.setup();
    render(<PendenciasB3 status={{ ...statusVazio, incompletos: [incompletoSelic] }} />, { wrapper });
    await user.type(screen.getByLabelText("Quantidade"), "1,5");
    await user.type(screen.getByLabelText("Valor pago"), "150,00");
    const botaoSalvar = screen.getByRole("button", { name: "Salvar saldo" });
    await user.click(botaoSalvar);

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(botaoSalvar).toHaveFocus();

  });

  it("foco ao fechar com Cancelar volta ao botão 'Salvar saldo'", async () => {
    const user = userEvent.setup();
    render(<PendenciasB3 status={{ ...statusVazio, incompletos: [incompletoSelic] }} />, { wrapper });
    await user.type(screen.getByLabelText("Quantidade"), "1,5");
    await user.type(screen.getByLabelText("Valor pago"), "150,00");
    const botaoSalvar = screen.getByRole("button", { name: "Salvar saldo" });
    await user.click(botaoSalvar);

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancelar" }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(botaoSalvar).toHaveFocus();
  });

  it("foco após erro na gravação volta ao botão 'Salvar saldo'", async () => {
    const user = userEvent.setup();
    invokeCommandMock.mockRejectedValueOnce(new Error("erro de rede"));
    render(<PendenciasB3 status={{ ...statusVazio, incompletos: [incompletoSelic] }} />, { wrapper });
    await user.type(screen.getByLabelText("Quantidade"), "1,5");
    await user.type(screen.getByLabelText("Valor pago"), "150,00");
    const botaoSalvar = screen.getByRole("button", { name: "Salvar saldo" });
    await user.click(botaoSalvar);

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Confirmar" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Não foi possível salvar o saldo. Tente de novo.",
        expect.objectContaining({ duration: Infinity, closeButton: true }),
      ),
    );
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(botaoSalvar).toHaveFocus();
  });

  // Trava que erro do backend ao salvar saldo exibe toast.error e fecha o diálogo via onSettled.
  it("gravação com erro do Rust exibe toast.error e fecha o diálogo de confirmação", async () => {
    invokeCommandMock.mockRejectedValueOnce(new Error("erro de rede"));
    render(<PendenciasB3 status={{ ...statusVazio, incompletos: [incompletoSelic] }} />, { wrapper });
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "1,5" } });
    fireEvent.change(screen.getByLabelText("Valor pago"), { target: { value: "150,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar saldo" }));

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Não foi possível salvar o saldo. Tente de novo.", expect.objectContaining({ duration: Infinity, closeButton: true })),
    );
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  // Trava que o botão 'Salvar saldo' recebe aria-disabled='true' durante a gravação em voo.
  it("o botão 'Salvar saldo' tem aria-disabled enquanto a gravação está em voo", async () => {
    let resolver: (val: unknown) => void;
    invokeCommandMock.mockImplementation(
      (cmd: string) =>
        new Promise((resolve) => {
          if (cmd === "portfolio_abertura_b3") {
            resolver = resolve;
          } else {
            resolve(statusVazio);
          }
        }),
    );

    render(<PendenciasB3 status={{ ...statusVazio, incompletos: [incompletoSelic] }} />, { wrapper });
    const botaoSalvar = screen.getByRole("button", { name: "Salvar saldo" });
    expect(botaoSalvar).not.toHaveAttribute("aria-disabled");

    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "1,5" } });
    fireEvent.change(screen.getByLabelText("Valor pago"), { target: { value: "150,00" } });
    fireEvent.click(botaoSalvar);

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));

    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_abertura_b3", expect.anything()));
    expect(botaoSalvar).toHaveAttribute("aria-disabled", "true");

    resolver!({ ...statusVazio, incompletos: [] });
    await waitFor(() => expect(botaoSalvar).not.toHaveAttribute("aria-disabled"));
  });

  it("renda fixa em aberto é só informativa", () => {
    render(
      <PendenciasB3
        status={{
          ...statusVazio,
          rendaFixaAberta: [{ ativoChave: "CDB:X", produtoB3: "CDB - X - BANCO", custoCentavos: 100000 }],
        }}
      />,
      { wrapper },
    );
    expect(screen.getByText("CDB - X - BANCO")).toBeInTheDocument();
    expect(screen.getByText("R$ 1.000,00")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("com 4 itens (3 visíveis + 'Ver mais 1'), digitar no 3º item, 'Ver mais', 'Ver menos' e o valor continua", () => {
    const itens: PendenciaIncompleto[] = [
      { ...incompletoSelic, ativoChave: "CHAVE-1", ticker: "Item 1" },
      { ...incompletoSelic, ativoChave: "CHAVE-2", ticker: "Item 2" },
      { ...incompletoSelic, ativoChave: "CHAVE-3", ticker: "Item 3" },
      { ...incompletoSelic, ativoChave: "CHAVE-4", ticker: "Item 4" },
    ];
    render(<PendenciasB3 status={{ ...statusVazio, incompletos: itens }} />, { wrapper });
    const inputsQtd = screen.getAllByLabelText("Quantidade");
    const inputsVal = screen.getAllByLabelText("Valor pago");
    expect(inputsQtd).toHaveLength(3);

    fireEvent.change(inputsQtd[2], { target: { value: "30" } });
    fireEvent.change(inputsVal[2], { target: { value: "3000" } });

    fireEvent.click(screen.getByRole("button", { name: "Ver mais 1" }));
    const inputsQtdExpandido = screen.getAllByLabelText("Quantidade");
    expect(inputsQtdExpandido).toHaveLength(4);
    expect(inputsQtdExpandido[2]).toHaveValue("30");

    fireEvent.change(inputsQtdExpandido[3], { target: { value: "40" } });
    fireEvent.change(screen.getAllByLabelText("Valor pago")[3], { target: { value: "4000" } });

    fireEvent.click(screen.getByRole("button", { name: "Ver menos" }));
    expect(screen.getAllByLabelText("Quantidade")).toHaveLength(3);
    expect(screen.getAllByLabelText("Quantidade")[2]).toHaveValue("30");
    expect(screen.getAllByLabelText("Valor pago")[2]).toHaveValue("3000");

    fireEvent.click(screen.getByRole("button", { name: "Ver mais 1" }));
    expect(screen.getAllByLabelText("Quantidade")[3]).toHaveValue("40");
    expect(screen.getAllByLabelText("Valor pago")[3]).toHaveValue("4000");
  });

  it("rascunho do saldo some mesmo se o item for ocultado por 'Ver menos' antes de a gravação responder", async () => {
    let resolverAbertura!: (val: unknown) => void;
    const promessaAbertura = new Promise((resolve) => {
      resolverAbertura = resolve;
    });
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "portfolio_abertura_b3") return promessaAbertura;
      return Promise.resolve({ ...statusVazio, incompletos: [] });
    });

    const itens: PendenciaIncompleto[] = [
      { ...incompletoSelic, ativoChave: "CHAVE-1", ticker: "Item 1" },
      { ...incompletoSelic, ativoChave: "CHAVE-2", ticker: "Item 2" },
      { ...incompletoSelic, ativoChave: "CHAVE-3", ticker: "Item 3" },
      { ...incompletoSelic, ativoChave: "CHAVE-4", ticker: "Item 4" },
    ];
    render(<PendenciasB3 status={{ ...statusVazio, incompletos: itens }} />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "Ver mais 1" }));
    fireEvent.change(screen.getAllByLabelText("Quantidade")[3], { target: { value: "10" } });
    fireEvent.change(screen.getAllByLabelText("Valor pago")[3], { target: { value: "1000" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Salvar saldo" })[3]);

    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "portfolio_abertura_b3",
        expect.objectContaining({ ativoChave: "CHAVE-4" }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Ver menos", hidden: true }));
    expect(screen.getAllByLabelText("Quantidade")).toHaveLength(3);

    resolverAbertura({ ...statusVazio, incompletos: itens });

    fireEvent.click(screen.getByRole("button", { name: "Ver mais 1" }));

    await waitFor(() => {
      expect(screen.getAllByLabelText("Quantidade")[3]).toHaveValue("");
      expect(screen.getAllByLabelText("Valor pago")[3]).toHaveValue("");
    });
  });

  it("depois de gravar com sucesso o rascunho some", async () => {
    invokeCommandMock.mockResolvedValue({ ...statusVazio, incompletos: [] });
    render(<PendenciasB3 status={{ ...statusVazio, incompletos: [incompletoSelic] }} />, { wrapper });
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("Valor pago"), { target: { value: "1000" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar saldo" }));

    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "portfolio_abertura_b3",
        expect.objectContaining({ ativoChave: "TESOURO SELIC 2029" }),
      ),
    );

    await waitFor(() => {
      expect(screen.getByLabelText("Quantidade")).toHaveValue("");
      expect(screen.getByLabelText("Valor pago")).toHaveValue("");
    });
  });

  // decisão I-CAR-7 de 14/11/2026: escolher «Não mostrar na Carteira» confirma com «Pendência oculta.» e oferece desfazer
  it("escolher 'Não mostrar na Carteira' confirma com 'Pendência oculta.' e oferece desfazer", async () => {
    invokeCommandMock.mockResolvedValue({ ...statusVazio, semVinculo: [] });
    render(<PendenciasB3 status={{ ...statusVazio, semVinculo: [pendenciaIpca] }} />, { wrapper });
    fireEvent.change(screen.getByLabelText("É qual destes?"), { target: { value: "__ignorar__" } });
    fireEvent.click(screen.getByRole("button", { name: "Ocultar" }));

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_vincular_b3", {
        ativoChave: "TESOURO IPCA+ 2050",
        ativoId: null,
      }),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Pendência oculta.",
        expect.objectContaining({ action: expect.anything(), duration: 5000 }),
      ),
    );
  });

  // decisão I-CAR-7 de 14/11/2026: salvar saldo de abertura confirma com «Saldo de abertura salvo.»
  it("salvar saldo de abertura confirma com 'Saldo de abertura salvo.'", async () => {
    invokeCommandMock.mockResolvedValue({ ...statusVazio, incompletos: [] });
    render(<PendenciasB3 status={{ ...statusVazio, incompletos: [incompletoSelic] }} />, { wrapper });
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "1,5" } });
    fireEvent.change(screen.getByLabelText("Valor pago"), { target: { value: "150,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar saldo" }));

    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "portfolio_abertura_b3",
        expect.objectContaining({
          ativoChave: "TESOURO SELIC 2029",
          quantidadeMicros: 1500000,
          valorCentavos: 15000,
        }),
      ),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Saldo de abertura salvo.",
        expect.objectContaining({ duration: 2000 }),
      ),
    );
  });

  it("Enter com foco em Cancelar fecha sem gravar e foco inicial não fica em Confirmar", async () => {
    const user = userEvent.setup();
    render(<PendenciasB3 status={{ ...statusVazio, incompletos: [incompletoSelic] }} />, { wrapper });
    await user.type(screen.getByLabelText("Quantidade"), "1,5");
    await user.type(screen.getByLabelText("Valor pago"), "150,00");
    await user.click(screen.getByRole("button", { name: "Salvar saldo" }));

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    const btnConfirmar = screen.getByRole("button", { name: "Confirmar" });
    const btnCancelar = screen.getByRole("button", { name: "Cancelar" });
    expect(btnConfirmar).not.toHaveFocus();

    btnCancelar.focus();
    await user.keyboard("{Enter}");
    expect(invokeCommandMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("durante abertura.isPending o alertdialog não fecha, mostra 'Salvando…' e usa aria-disabled sem disabled", async () => {
    const user = userEvent.setup();
    let resolver!: (v: unknown) => void;
    invokeCommandMock.mockImplementation(
      (cmd: string) =>
        new Promise((resolve) => {
          if (cmd === "portfolio_abertura_b3") resolver = resolve;
          else resolve(statusVazio);
        }),
    );
    render(<PendenciasB3 status={{ ...statusVazio, incompletos: [incompletoSelic] }} />, { wrapper });
    await user.type(screen.getByLabelText("Quantidade"), "1,5");
    await user.type(screen.getByLabelText("Valor pago"), "150,00");
    await user.click(screen.getByRole("button", { name: "Salvar saldo" }));

    await user.click(screen.getByRole("button", { name: "Confirmar" }));

    const btnSalvando = await screen.findByRole("button", { name: "Salvando…" });
    const btnCancelar = screen.getByRole("button", { name: "Cancelar" });
    expect(btnSalvando).toHaveAttribute("aria-disabled", "true");
    expect(btnSalvando).not.toBeDisabled();
    expect(btnCancelar).toHaveAttribute("aria-disabled", "true");
    expect(btnCancelar).not.toBeDisabled();

    await user.keyboard("{Escape}");
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    await user.click(btnCancelar);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Fechar janela" }));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    resolver({ ...statusVazio, incompletos: [] });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it("select e inputs de pendências usam border-field-border para contraste WCAG 1.4.11", () => {
    render(
      <PendenciasB3 status={{ ...statusVazio, semVinculo: [pendenciaIpca], incompletos: [incompletoSelic] }} />,
      { wrapper },
    );
    for (const controle of [
      screen.getByLabelText("É qual destes?"),
      screen.getByLabelText("Quantidade"),
      screen.getByLabelText("Valor pago"),
    ]) {
      expect(controle).toHaveClass("border-field-border");
      expect(controle).not.toHaveClass("border-border");
    }
  });

  // INT-CAR-D5: foco no primeiro campo inválido, role="alert" no erro e Enter nos inputs com guarda IME/repeat
  it("(INT-CAR-D5) salvar inválido foca o primeiro campo inválido e exibe role='alert'", () => {
    render(<PendenciasB3 status={{ ...statusVazio, incompletos: [incompletoSelic] }} />, { wrapper });
    const botaoSalvar = screen.getByRole("button", { name: "Salvar saldo" });
    const inputQtd = screen.getByLabelText("Quantidade");
    const inputValor = screen.getByLabelText("Valor pago");

    fireEvent.click(botaoSalvar);
    expect(screen.getByRole("alert")).toHaveTextContent("Informe a quantidade e o valor pago, maiores que zero.");
    expect(inputQtd).toHaveFocus();

    fireEvent.change(inputQtd, { target: { value: "1,5" } });
    fireEvent.click(botaoSalvar);
    expect(inputValor).toHaveFocus();
  });

  it("(INT-CAR-D5) Enter em Quantidade ou Valor pago aciona salvarSaldo e respeita IME e repeat", () => {
    render(<PendenciasB3 status={{ ...statusVazio, incompletos: [incompletoSelic] }} />, { wrapper });
    const inputQtd = screen.getByLabelText("Quantidade");
    const inputValor = screen.getByLabelText("Valor pago");

    fireEvent.change(inputQtd, { target: { value: "1,5" } });
    fireEvent.change(inputValor, { target: { value: "150,00" } });

    // Guarda IME e repeat não abrem confirmação
    fireEvent.keyDown(inputValor, { key: "Enter", keyCode: 229 });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    fireEvent.keyDown(inputValor, { key: "Enter", repeat: true });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    // Enter válido em Valor pago abre confirmação
    fireEvent.keyDown(inputValor, { key: "Enter" });
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });

  // INT-CAR-D6: Ver mais N / Ver menos mantém foco no mesmo botão e conclusão de item move foco
  it("(INT-CAR-D6) 'Ver mais N' / 'Ver menos' preserva o foco no mesmo botão ao expandir e recolher", async () => {
    const user = userEvent.setup();
    const cinco = Array.from({ length: 5 }, (_, i) => ({ ...pendenciaIpca, ativoChave: `K${i}` }));
    render(<PendenciasB3 status={{ ...statusVazio, semVinculo: cinco }} />, { wrapper });

    const botaoToggle = screen.getByRole("button", { name: "Ver mais 2" });
    botaoToggle.focus();
    expect(botaoToggle).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "Ver menos" })).toBe(botaoToggle);
    expect(botaoToggle).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "Ver mais 2" })).toBe(botaoToggle);
    expect(botaoToggle).toHaveFocus();
  });

  it("(INT-CAR-D6) concluir Ligar com 2 itens move foco para o próximo item e concluir o último foca a seção", async () => {
    const item1: PendenciaSemVinculo = { ...pendenciaIpca, ativoChave: "K1", produtoB3: "Ativo 1" };
    const item2: PendenciaSemVinculo = { ...pendenciaIpca, ativoChave: "K2", produtoB3: "Ativo 2" };
    const rf: StatusB3["rendaFixaAberta"] = [{ ativoChave: "CDB:1", produtoB3: "CDB 1", custoCentavos: 100000 }];

    invokeCommandMock.mockResolvedValue({ ...statusVazio, semVinculo: [item2], rendaFixaAberta: rf });
    const { rerender } = render(
      <PendenciasB3 status={{ ...statusVazio, semVinculo: [item1, item2], rendaFixaAberta: rf }} />,
      { wrapper },
    );

    const botoesLigar = screen.getAllByRole("button", { name: "Ligar" });
    fireEvent.click(botoesLigar[0]);
    await waitFor(() => expect(toast.success).toHaveBeenCalled());

    rerender(<PendenciasB3 status={{ ...statusVazio, semVinculo: [item2], rendaFixaAberta: rf }} />);

    await waitFor(() => expect(screen.getByLabelText("É qual destes?")).toHaveFocus());

    // Agora conclui o último item focusável (só resta renda fixa informativa)
    invokeCommandMock.mockResolvedValue({ ...statusVazio, semVinculo: [], rendaFixaAberta: rf });
    fireEvent.click(screen.getByRole("button", { name: "Ligar" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));

    rerender(<PendenciasB3 status={{ ...statusVazio, semVinculo: [], rendaFixaAberta: rf }} />);

    const secao = screen.getByRole("region", { name: "Pendências da B3" });
    expect(secao).toHaveAttribute("tabindex", "-1");
    await waitFor(() => expect(secao).toHaveFocus());
  });

  it("(INT-CAR-D6) concluir Confirmar em ItemIncompleto move foco para o próximo item", async () => {
    const inc1: PendenciaIncompleto = { ...incompletoSelic, ativoChave: "INC-1", ticker: "Ativo 1" };
    const inc2: PendenciaIncompleto = { ...incompletoSelic, ativoChave: "INC-2", ticker: "Ativo 2" };
    invokeCommandMock.mockResolvedValue({ ...statusVazio, incompletos: [inc2] });

    const { rerender } = render(
      <PendenciasB3 status={{ ...statusVazio, incompletos: [inc1, inc2] }} />,
      { wrapper },
    );

    fireEvent.change(screen.getAllByLabelText("Quantidade")[0], { target: { value: "1,5" } });
    fireEvent.change(screen.getAllByLabelText("Valor pago")[0], { target: { value: "150,00" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Salvar saldo" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Saldo de abertura salvo.", expect.anything()));
    rerender(<PendenciasB3 status={{ ...statusVazio, incompletos: [inc2] }} />);

    await waitFor(() => expect(screen.getByLabelText("Quantidade")).toHaveFocus());
  });

  // INT-CAR-D7: feedback em voo (aria-busy e rótulos em voo)
  it("(INT-CAR-D7) ItemSemVinculo exibe 'Ligando…'/'Ocultando…' e aria-busy='true' em voo", async () => {
    let resolver!: (v: unknown) => void;
    invokeCommandMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolver = resolve;
        }),
    );

    render(<PendenciasB3 status={{ ...statusVazio, semVinculo: [pendenciaIpca] }} />, { wrapper });
    const botao = screen.getByRole("button", { name: "Ligar" });
    expect(botao).not.toHaveAttribute("aria-busy");
    fireEvent.click(botao);

    const botaoEmVoo = await screen.findByRole("button", { name: "Ligando…" });
    expect(botaoEmVoo).toHaveAttribute("aria-busy", "true");
    expect(botaoEmVoo).toHaveAttribute("aria-disabled", "true");

    resolver({ ...statusVazio, semVinculo: [] });
    await waitFor(() => expect(screen.getByRole("button", { name: "Ligar" })).not.toHaveAttribute("aria-busy"));

    // Ocultar também mostra Ocultando…
    fireEvent.change(screen.getByLabelText("É qual destes?"), { target: { value: "__ignorar__" } });
    fireEvent.click(screen.getByRole("button", { name: "Ocultar" }));
    const botaoOcultando = await screen.findByRole("button", { name: "Ocultando…" });
    expect(botaoOcultando).toHaveAttribute("aria-busy", "true");
    resolver({ ...statusVazio, semVinculo: [] });
    await waitFor(() => expect(screen.getByRole("button", { name: "Ocultar" })).not.toHaveAttribute("aria-busy"));
  });

  it("(INT-CAR-D7) Salvar saldo e Confirmar têm aria-busy='true' durante abertura.isPending", async () => {
    let resolver!: (v: unknown) => void;
    invokeCommandMock.mockImplementation(
      (cmd: string) =>
        new Promise((resolve) => {
          if (cmd === "portfolio_abertura_b3") resolver = resolve;
          else resolve(statusVazio);
        }),
    );

    render(<PendenciasB3 status={{ ...statusVazio, incompletos: [incompletoSelic] }} />, { wrapper });
    const botaoSalvar = screen.getByRole("button", { name: "Salvar saldo" });
    expect(botaoSalvar).not.toHaveAttribute("aria-busy");

    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "1,5" } });
    fireEvent.change(screen.getByLabelText("Valor pago"), { target: { value: "150,00" } });
    fireEvent.click(botaoSalvar);

    const botaoConfirmar = screen.getByRole("button", { name: "Confirmar" });
    expect(botaoConfirmar).not.toHaveAttribute("aria-busy");
    fireEvent.click(botaoConfirmar);

    const botaoSalvando = await screen.findByRole("button", { name: "Salvando…" });
    expect(botaoSalvando).toHaveAttribute("aria-busy", "true");
    expect(botaoSalvar).toHaveAttribute("aria-busy", "true");

    resolver({ ...statusVazio, incompletos: [] });
    await waitFor(() => expect(botaoSalvar).not.toHaveAttribute("aria-busy"));
  });

  // INT-CAR-D14: guarda desfazendoRef no pai + toast de confirmação "Vínculo desfeito."
  it("(INT-CAR-D14) Desfazer bloqueia reentrada em voo (mesmo após item desmontar) e confirma 'Vínculo desfeito.'", async () => {
    let resolverDesfazer!: (v: unknown) => void;
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "portfolio_desvincular_b3") {
        return new Promise((resolve) => {
          resolverDesfazer = resolve;
        });
      }
      return Promise.resolve({ ...statusVazio, semVinculo: [] });
    });

    const outraPendencia: PendenciaSemVinculo = { ...pendenciaIpca, ativoChave: "OUTRO", produtoB3: "Outro" };
    const { rerender } = render(
      <PendenciasB3 status={{ ...statusVazio, semVinculo: [pendenciaIpca, outraPendencia] }} />,
      { wrapper },
    );

    // Liga o primeiro item e depois desmonta-o via rerender
    fireEvent.click(screen.getAllByRole("button", { name: "Ligar" })[0]);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Ligado", expect.anything()));
    const opcoesPrimeiro = vi.mocked(toast.success).mock.calls[0][1] as unknown as { action: { onClick: () => void } };

    rerender(<PendenciasB3 status={{ ...statusVazio, semVinculo: [outraPendencia] }} />);

    // Dispara Desfazer do primeiro (fica em voo) e tenta reentrada imediata via onClick e Ctrl+Z
    opcoesPrimeiro.action.onClick();
    opcoesPrimeiro.action.onClick();
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_desvincular_b3", {
        ativoChave: "TESOURO IPCA+ 2050",
      }),
    );
    expect(invokeCommandMock.mock.calls.filter(([cmd]) => cmd === "portfolio_desvincular_b3")).toHaveLength(1);
    expect(toast.success).not.toHaveBeenCalledWith("Vínculo desfeito.", expect.anything());

    resolverDesfazer({ ...statusVazio, semVinculo: [pendenciaIpca, outraPendencia] });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Vínculo desfeito.", expect.objectContaining({ duration: 2000 })),
    );

    // Após concluir o primeiro Desfazer, a guarda no pai é liberada para uma nova ação
    fireEvent.click(screen.getByRole("button", { name: "Ligar" }));
    await waitFor(() =>
      expect(vi.mocked(toast.success).mock.calls.filter(([msg]) => msg === "Ligado")).toHaveLength(2),
    );
    const chamadasLigado = vi.mocked(toast.success).mock.calls.filter(([msg]) => msg === "Ligado");
    const chamadaSegundo = chamadasLigado[chamadasLigado.length - 1]?.[1] as unknown as {
      action: { onClick: () => void };
    };
    chamadaSegundo.action.onClick();
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_desvincular_b3", {
        ativoChave: "OUTRO",
      }),
    );
    resolverDesfazer({ ...statusVazio, semVinculo: [outraPendencia] });
    await waitFor(() =>
      expect(vi.mocked(toast.success).mock.calls.filter(([msg]) => msg === "Vínculo desfeito.")).toHaveLength(2),
    );
  });

  it("INT-CAR-D6 · ao resolver a última pendência sem renda fixa restante, chama onSemPendencias", async () => {
    invokeCommandMock.mockResolvedValue({ ...statusVazio, semVinculo: [] });
    const onSemPendencias = vi.fn();

    const { rerender } = render(
      <PendenciasB3
        status={{ ...statusVazio, semVinculo: [pendenciaIpca] }}
        onSemPendencias={onSemPendencias}
      />,
      { wrapper },
    );

    fireEvent.click(screen.getByRole("button", { name: "Ligar" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Ligado", expect.anything()));

    rerender(<PendenciasB3 status={{ ...statusVazio, semVinculo: [] }} onSemPendencias={onSemPendencias} />);
    await waitFor(() => expect(onSemPendencias).toHaveBeenCalledTimes(1));
  });

  it("B-CAR-1: sincroniza escolha para nova sugestão quando não foi escolhida manualmente, mas preserva escolha manual", () => {
    const semSugestao: PendenciaSemVinculo = {
      ...pendenciaIpca,
      sugestoes: [],
    };
    const manualIgnorar: PendenciaSemVinculo = {
      ...pendenciaIpca,
      ativoChave: "VALE3",
      produtoB3: "VALE ON",
      sugestoes: [],
    };

    const { rerender } = render(
      <PendenciasB3 status={{ ...statusVazio, semVinculo: [semSugestao, manualIgnorar] }} />,
      { wrapper },
    );

    const selects = screen.getAllByLabelText("É qual destes?") as HTMLSelectElement[];
    expect(selects[0].value).toBe("__novo__");
    expect(selects[1].value).toBe("__novo__");

    // Usuário escolhe manualmente "Não mostrar na Carteira" no segundo item
    fireEvent.change(selects[1], { target: { value: "__ignorar__" } });
    expect(selects[1].value).toBe("__ignorar__");

    // statusB3 atualiza trazendo sugestões para ambos os itens
    rerender(
      <PendenciasB3
        status={{
          ...statusVazio,
          semVinculo: [
            { ...semSugestao, sugestoes: [{ id: "id-novo-ipca", ticker: "Tesouro IPCA+ 2050" }] },
            { ...manualIgnorar, sugestoes: [{ id: "id-vale", ticker: "VALE3" }] },
          ],
        }}
      />,
    );

    const selectsAtualizados = screen.getAllByLabelText("É qual destes?") as HTMLSelectElement[];
    expect(selectsAtualizados[0].value).toBe("id-novo-ipca");
    expect(screen.getByRole("button", { name: "Ligar" })).toBeInTheDocument();
    expect(selectsAtualizados[1].value).toBe("__ignorar__");
  });
});
