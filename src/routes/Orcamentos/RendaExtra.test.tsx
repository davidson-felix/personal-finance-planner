import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { definirOculto } from "@/lib/privacidade";
import { criarQueryClient } from "@/lib/queryClient";
import type { CandidatoRendaExtra, LinhaRendaExtraDto } from "@/types/rendaExtra";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
const { avisarErroMock, avisarGravadoMock, oferecerDesfazerMock } = vi.hoisted(() => ({
  avisarErroMock: vi.fn(),
  avisarGravadoMock: vi.fn(),
  oferecerDesfazerMock: vi.fn(),
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("@/lib/feedback", () => ({
  avisarErro: avisarErroMock,
  avisarGravado: avisarGravadoMock,
}));
vi.mock("@/lib/desfazerProtecao", () => ({
  oferecerDesfazer: oferecerDesfazerMock,
}));

import { RendaExtra } from "./RendaExtra";

const MANUAL: LinhaRendaExtraDto = {
  id: 1,
  ano: "2026",
  mes: "10",
  valorLiquidoCentavos: 15000,
  descricao: "Venda de teclado",
  origem: "manual",
  caminhoDocumento: null,
  hashSha256: null,
  confirmadoEm: "2026-10-05T10:00:00Z",
  desfeitoEm: null,
};
const COMPROVANTE: LinhaRendaExtraDto = {
  ...MANUAL,
  id: 2,
  valorLiquidoCentavos: 32050,
  descricao: "pix-recebido",
  origem: "comprovante",
  caminhoDocumento: "C:/docs/2026/Contas/OUT/Renda Extra/pix-recebido.pdf",
  hashSha256: "a".repeat(64),
};

const CANDIDATO_NOME: CandidatoRendaExtra = {
  id: 10,
  ano: "2026",
  mes: "10",
  valorCentavos: 15000,
  descricao: "estorno loja",
  motivo: "nome",
  arquivo: "estorno loja.pdf",
};

const CANDIDATO_ENVIADO: CandidatoRendaExtra = {
  id: 12,
  ano: "2026",
  mes: "10",
  valorCentavos: null,
  descricao: "pix-enviado",
  motivo: "enviado_na_pasta",
  arquivo: "pix-enviado.pdf",
};

const CANDIDATO_OUTRO_MES: CandidatoRendaExtra = {
  id: 13,
  ano: "2026",
  mes: "11",
  valorCentavos: 50000,
  descricao: "freela nov",
  motivo: "nome",
  arquivo: "freela nov.pdf",
};

function respostas(lista: LinhaRendaExtraDto[], extras: Record<string, unknown> = {}) {
  invokeCommandMock.mockImplementation(async (comando: string) => {
    if (comando in extras) {
      const r = extras[comando];
      if (r instanceof Error) throw r;
      return r;
    }
    if (comando === "renda_extra_listar") return { linhas: lista, aConfirmar: [] };
    return null;
  });
}

function montar({
  abrir = true,
  somada = true,
  queryClient = criarQueryClient(),
}: {
  abrir?: boolean;
  somada?: boolean;
  queryClient?: ReturnType<typeof criarQueryClient>;
} = {}) {
  queryClient.setDefaultOptions({ queries: { retry: false } });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RendaExtra ano="2026" mes="10" somada={somada} />
    </QueryClientProvider>,
  );
  if (abrir) {
    // O painel nasce fechado (decisão V-ORC-2 de 12/11/2026): sem o trecho, o teste tem de reprovar.
    fireEvent.click(screen.getByRole("button", { expanded: false }));
  }
  return view;
}

describe("RendaExtra", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    oferecerDesfazerMock.mockReset();
    avisarGravadoMock.mockReset();
    avisarErroMock.mockReset();
  });

  it("V-ORC-2: o painel nasce fechado e o trecho diz o total", async () => {
    const user = userEvent.setup();
    respostas([MANUAL, COMPROVANTE]);
    const queryClient = criarQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false } });
    render(
      <QueryClientProvider client={queryClient}>
        <RendaExtra ano="2026" mes="10" somada />
      </QueryClientProvider>,
    );
    const botaoTrecho = await screen.findByRole("button", { expanded: false });
    await waitFor(() => expect(botaoTrecho.textContent).toMatch(/^\+ R\$\s*[\d.,]+ de renda extra$/));
    expect(screen.queryByRole("button", { name: "Adicionar renda extra" })).toBeNull();

    await user.click(botaoTrecho);
    expect(botaoTrecho).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Adicionar renda extra" })).toBeInTheDocument();
    const painelId = botaoTrecho.getAttribute("aria-controls");
    expect(painelId).toBeTruthy();
    expect(document.getElementById(painelId!)).toBeInTheDocument();
  });

  it("sem receita o trecho não leva o «+»", async () => {
    respostas([MANUAL, COMPROVANTE]);
    const queryClient = criarQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false } });
    render(
      <QueryClientProvider client={queryClient}>
        <RendaExtra ano="2026" mes="10" somada={false} />
      </QueryClientProvider>,
    );
    const botaoTrecho = await screen.findByRole("button", { expanded: false });
    await waitFor(() => expect(botaoTrecho.textContent).toMatch(/^R\$\s*[\d.,]+ de renda extra$/));
  });

  it("sem renda o trecho diz só «Renda extra»", async () => {
    respostas([]);
    const queryClient = criarQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false } });
    render(
      <QueryClientProvider client={queryClient}>
        <RendaExtra ano="2026" mes="10" somada />
      </QueryClientProvider>,
    );
    const botaoTrecho = await screen.findByRole("button", { expanded: false });
    expect(botaoTrecho.textContent).toBe("Renda extra");
  });

  it("com receita para confirmar o painel abre sozinho e o trecho avisa", async () => {
    const user = userEvent.setup();
    respostas([], {
      renda_extra_listar: {
        linhas: [],
        aConfirmar: [CANDIDATO_NOME],
      },
    });
    const queryClient = criarQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false } });
    render(
      <QueryClientProvider client={queryClient}>
        <RendaExtra ano="2026" mes="10" somada />
      </QueryClientProvider>,
    );
    const botaoTrecho = await screen.findByRole("button", { expanded: true });
    expect(botaoTrecho.textContent).toContain("1 para confirmar");
    expect(screen.getByRole("region", { name: "Receitas para confirmar" })).toBeInTheDocument();

    await user.click(botaoTrecho);
    expect(botaoTrecho).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("region", { name: "Receitas para confirmar" })).toBeNull();
  });

  it("falha ao listar abre o painel e o trecho diz que não leu", async () => {
    respostas([], { renda_extra_listar: new Error("banco ocupado") });
    const queryClient = criarQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false } });
    render(
      <QueryClientProvider client={queryClient}>
        <RendaExtra ano="2026" mes="10" somada />
      </QueryClientProvider>,
    );
    const botaoTrecho = await screen.findByRole("button", { expanded: true });
    expect(botaoTrecho.textContent).toContain("Renda extra: não foi possível ler");
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
  });

  it("lista descrição, valor e selo de origem", async () => {
    respostas([MANUAL, COMPROVANTE]);
    montar();
    expect(await screen.findByText("Venda de teclado")).toBeInTheDocument();
    expect(screen.getByText(/digitada por você/)).toBeInTheDocument();
    expect(screen.getByText(/lida de comprovante/)).toBeInTheDocument();
    expect(screen.queryByText("manual")).toBeNull();
    expect(screen.getByText(/320,50/)).toBeInTheDocument();
  });

  it("V-ORC-1/7: nenhum botão cheio e nenhum valor solto no bloco", async () => {
    respostas([MANUAL, COMPROVANTE]);
    const { container } = montar();
    expect(await screen.findByText("Venda de teclado")).toBeInTheDocument();
    expect(container.querySelector(".bg-primary, .bg-cta, .rounded-full, .font-mono")).toBeNull();
    const btnAdicionar = screen.getByRole("button", { name: "Adicionar renda extra" });
    const btnLer = screen.getByRole("button", { name: "Ler comprovantes agora" });
    const btnRemoverManual = screen.getByRole("button", { name: "Remover Venda de teclado" });
    const btnRemoverComprovante = screen.getByRole("button", { name: "Remover pix-recebido" });
    expect(btnAdicionar).toHaveClass("h-11");
    expect(btnLer).toHaveClass("h-11");
    expect(btnRemoverManual).toHaveClass("h-11");
    expect(btnRemoverComprovante).toHaveClass("h-11");
  });

  it("V-ORC-4: «Para confirmar» e o candidato não têm moldura no bloco", async () => {
    respostas([], {
      renda_extra_listar: {
        linhas: [],
        aConfirmar: [CANDIDATO_NOME],
      },
    });
    montar();
    const regiao = await screen.findByRole("region", { name: "Receitas para confirmar" });
    expect(regiao).not.toHaveClass("border");
    expect(regiao.querySelector(".rounded-card.border")).toBeNull();
  });

  it("sem renda no mês mostra o estado vazio com a ação direta", async () => {
    respostas([]);
    montar();
    expect(
      await screen.findByText(
        "Nenhuma renda extra neste mês. Adicione uma ou coloque o comprovante na pasta Renda Extra do mês.",
      ),
    ).toBeInTheDocument();
  });

  it("enquanto a lista carrega não diz que não há renda extra", async () => {
    let liberar: (v: unknown) => void = () => {};
    const presa = new Promise((r) => {
      liberar = r;
    });
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "renda_extra_listar") return presa;
      return null;
    });
    montar();
    expect(await screen.findByRole("status")).toHaveTextContent("Carregando…");
    expect(
      screen.queryByText(
        "Nenhuma renda extra neste mês. Adicione uma ou coloque o comprovante na pasta Renda Extra do mês.",
      ),
    ).not.toBeInTheDocument();
    liberar({ linhas: [], aConfirmar: [] });
    expect(
      await screen.findByText(
        "Nenhuma renda extra neste mês. Adicione uma ou coloque o comprovante na pasta Renda Extra do mês.",
      ),
    ).toBeInTheDocument();
  });

  it("Enter grava descrição e valor do mês, e Enter duplo manda uma vez só", async () => {
    const user = userEvent.setup();
    respostas([]);
    montar();
    await user.click(await screen.findByRole("button", { name: "Adicionar renda extra" }));
    await user.type(screen.getByLabelText("Descrição"), "Consultoria");
    await user.type(screen.getByLabelText("Valor"), "150,00");
    await user.keyboard("{Enter}{Enter}");
    await waitFor(() => {
      const chamadas = invokeCommandMock.mock.calls.filter((c) => c[0] === "renda_extra_adicionar_manual");
      expect(chamadas).toHaveLength(1);
      expect(chamadas[0][1]).toEqual({ ano: "2026", mes: "10", valorCentavos: 15000, descricao: "Consultoria" });
    });
  });

  it("Enter no Cancelar fecha o formulário sem gravar", async () => {
    const user = userEvent.setup();
    respostas([]);
    montar();
    await user.click(await screen.findByRole("button", { name: "Adicionar renda extra" }));
    await user.type(screen.getByLabelText("Descrição"), "Consultoria");
    await user.type(screen.getByLabelText("Valor"), "150,00");
    await user.tab();
    await user.tab();
    expect(screen.getByRole("button", { name: "Cancelar" })).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(screen.queryByLabelText("Descrição")).not.toBeInTheDocument();
    });
    const chamadas = invokeCommandMock.mock.calls.filter((c) => c[0] === "renda_extra_adicionar_manual");
    expect(chamadas).toHaveLength(0);
  });

  it("falha ao gravar aparece em role alert", async () => {
    const user = userEvent.setup();
    respostas([], { renda_extra_adicionar_manual: new Error("valor inválido") });
    montar();
    await user.click(await screen.findByRole("button", { name: "Adicionar renda extra" }));
    await user.type(screen.getByLabelText("Descrição"), "X");
    await user.type(screen.getByLabelText("Valor"), "10,00");
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });

  it("Ler comprovantes agora mostra o resumo e os arquivos sem valor lido", async () => {
    const user = userEvent.setup();
    respostas([], {
      renda_extra_ler_pastas: {
        gravados: 2,
        jaConhecidos: 1,
        naoLidos: [{ arquivo: "borrado.jpg", motivo: "Não deu para ler o valor." }],
      },
    });
    montar();
    await user.click(await screen.findByRole("button", { name: "Ler comprovantes agora" }));
    expect(await screen.findByText("2 novos, 1 já conhecido, 1 sem valor lido")).toBeInTheDocument();
    expect(screen.getByText(/borrado\.jpg/)).toBeInTheDocument();
    expect(screen.getByText(/Não deu para ler o valor\./)).toBeInTheDocument();
  });

  it("Salvar grava com o mouse e Cancelar fecha devolvendo o foco ao botão Adicionar", async () => {
    const user = userEvent.setup();
    respostas([]);
    montar();
    const adicionar = await screen.findByRole("button", { name: "Adicionar renda extra" });
    await user.click(adicionar);
    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByLabelText("Descrição")).not.toBeInTheDocument();
    expect(adicionar).toHaveFocus();

    await user.click(adicionar);
    await user.type(screen.getByLabelText("Descrição"), "Bico");
    await user.type(screen.getByLabelText("Valor"), "80,00");
    await user.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("renda_extra_adicionar_manual", {
        ano: "2026",
        mes: "10",
        valorCentavos: 8000,
        descricao: "Bico",
      }),
    );
  });

  it("clique duplo em Ler comprovantes agora lê uma vez só", async () => {
    const user = userEvent.setup();
    let liberar: (v: unknown) => void = () => {};
    const presa = new Promise((r) => {
      liberar = r;
    });
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "renda_extra_listar") return { linhas: [], aConfirmar: [] };
      if (comando === "renda_extra_ler_pastas") return presa;
      return null;
    });
    montar();
    const botao = await screen.findByRole("button", { name: "Ler comprovantes agora" });
    await user.click(botao);
    await user.click(botao);
    liberar({ gravados: 0, jaConhecidos: 0, naoLidos: [] });
    await screen.findByText("0 novos, 0 já conhecidos, 0 sem valor lido");
    const leituras = invokeCommandMock.mock.calls.filter((c) => c[0] === "renda_extra_ler_pastas");
    expect(leituras).toHaveLength(1);
  });

  it("o botão da linha diz Remover", async () => {
    respostas([MANUAL]);
    montar();
    const botao = await screen.findByRole("button", { name: "Remover Venda de teclado" });
    expect(botao).toHaveTextContent("Remover");
  });

  it("remover entrada manual oferece Desfazer, e o Desfazer grava de novo", async () => {
    const user = userEvent.setup();
    respostas([MANUAL]);
    montar();
    await user.click(await screen.findByRole("button", { name: "Remover Venda de teclado" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("renda_extra_desfazer", { id: 1 });
      expect(oferecerDesfazerMock).toHaveBeenCalledWith(
        "Renda extra «Venda de teclado» removida.",
        expect.any(Function),
        "toast-orcamento",
        { empilhar: true },
      );
    });
    const voltar = oferecerDesfazerMock.mock.calls[0][1];
    await act(async () => {
      await voltar();
    });
    expect(invokeCommandMock).toHaveBeenCalledWith("renda_extra_adicionar_manual", {
      ano: "2026",
      mes: "10",
      valorCentavos: 15000,
      descricao: "Venda de teclado",
    });
  });

  it("remover comprovante pede confirmação e só remove ao confirmar", async () => {
    const user = userEvent.setup();
    respostas([COMPROVANTE]);
    montar();
    await user.click(await screen.findByRole("button", { name: "Remover pix-recebido" }));
    expect(screen.getByText("Remover comprovante?")).toBeInTheDocument();
    expect(
      screen.getByText(
        "O comprovante «pix-recebido» sai da receita deste mês. O arquivo continua na pasta, mas a leitura não o traz de volta.",
      ),
    ).toBeInTheDocument();
    expect(invokeCommandMock).not.toHaveBeenCalledWith("renda_extra_desfazer", { id: 2 });
    await user.click(screen.getByRole("button", { name: "Remover" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("renda_extra_desfazer", { id: 2 });
      expect(avisarGravadoMock).toHaveBeenCalledWith("Comprovante «pix-recebido» saiu da receita.");
    });
  });

  it("remover pelo teclado leva o foco ao Remover seguinte, ou ao Adicionar se esvaziou", async () => {
    const user = userEvent.setup();
    let listaAtual = [MANUAL, COMPROVANTE];
    invokeCommandMock.mockImplementation(async (comando: string, args?: unknown) => {
      if (comando === "renda_extra_listar") return { linhas: listaAtual, aConfirmar: [] };
      if (comando === "renda_extra_desfazer") {
        const id = (args as { id: number }).id;
        listaAtual = listaAtual.filter((l) => l.id !== id);
        return null;
      }
      return null;
    });
    montar();
    const primeiroBotao = await screen.findByRole("button", { name: "Remover Venda de teclado" });
    primeiroBotao.focus();
    expect(primeiroBotao).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Remover pix-recebido" })).toHaveFocus();
    });
    await user.keyboard("{Enter}");
    const botaoConfirmar = await screen.findByRole("button", { name: "Remover" });
    await user.click(botaoConfirmar);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Adicionar renda extra" })).toHaveFocus();
    });
  });

  it("Desfazer tira a linha pelo id", async () => {
    const user = userEvent.setup();
    respostas([MANUAL]);
    montar();
    await user.click(await screen.findByRole("button", { name: "Remover Venda de teclado" }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("renda_extra_desfazer", { id: 1 }),
    );
  });

  it("falha ao listar mostra o erro e Tentar de novo, não a lista vazia", async () => {
    respostas([], { renda_extra_listar: new Error("banco ocupado") });
    montar();
    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Não foi possível ler a renda extra deste mês.");
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
    expect(
      screen.queryByText(
        "Nenhuma renda extra neste mês. Adicione uma ou coloque o comprovante na pasta Renda Extra do mês.",
      ),
    ).not.toBeInTheDocument();
  });

  it("dois cliques em Desfazer desfazem uma vez e oferecem um aviso só", async () => {
    let liberar: (v: unknown) => void = () => {};
    const presa = new Promise((r) => {
      liberar = r;
    });
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "renda_extra_listar") return { linhas: [MANUAL], aConfirmar: [] };
      if (comando === "renda_extra_desfazer") return presa;
      return null;
    });
    montar();
    const botao = await screen.findByRole("button", { name: "Remover Venda de teclado" });
    await act(async () => {
      botao.click();
      botao.click();
    });
    liberar(null);
    await waitFor(() => {
      const chamadas = invokeCommandMock.mock.calls.filter((c) => c[0] === "renda_extra_desfazer");
      expect(chamadas).toHaveLength(1);
    });
  });

  it("falha ao mostrar o aviso de desfeito não mostra erro de desfazer", async () => {
    const user = userEvent.setup();
    oferecerDesfazerMock.mockImplementation(() => {
      throw new Error("toast indisponível");
    });
    respostas([MANUAL]);
    montar();
    await user.click(await screen.findByRole("button", { name: "Remover Venda de teclado" }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("renda_extra_desfazer", { id: 1 }),
    );
    expect(avisarErroMock).not.toHaveBeenCalledWith(expect.stringContaining("Não deu para desfazer."));
  });

  it("erro do banco ao salvar renda extra não contém «database» nem «Error:»", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "renda_extra_listar") return { linhas: [], aConfirmar: [] };
      if (comando === "renda_extra_adicionar_manual") {
        throw new Error("erro ao salvar renda extra: database is locked");
      }
      return null;
    });
    const user = userEvent.setup();
    montar();
    await user.click(await screen.findByRole("button", { name: "Adicionar renda extra" }));
    await user.type(screen.getByLabelText("Descrição"), "Freelance");
    await user.type(screen.getByLabelText("Valor"), "500");
    await user.click(screen.getByRole("button", { name: "Salvar" }));
    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Não deu para gravar a renda extra. Tente de novo.");
    expect(alerta.textContent).not.toContain("database");
    expect(alerta.textContent).not.toContain("Error:");
  });

  it("durante a gravação mostra Salvando…, aria-disabled e campos readOnly", async () => {
    let liberar: (v: unknown) => void = () => {};
    const presa = new Promise((r) => {
      liberar = r;
    });
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "renda_extra_listar") return { linhas: [], aConfirmar: [] };
      if (comando === "renda_extra_adicionar_manual") return presa;
      return null;
    });
    const user = userEvent.setup();
    montar();
    await user.click(await screen.findByRole("button", { name: "Adicionar renda extra" }));
    const campoDescricao = screen.getByLabelText("Descrição");
    const campoValor = screen.getByLabelText("Valor");
    await user.type(campoDescricao, "Freelance");
    await user.type(campoValor, "500");
    await user.click(screen.getByRole("button", { name: "Salvar" }));

    const botaoSalvar = await screen.findByRole("button", { name: "Salvando…" });
    expect(botaoSalvar).toHaveAttribute("aria-disabled", "true");
    expect(campoDescricao).toHaveAttribute("readonly");
    expect(campoValor).toHaveAttribute("readonly");

    liberar({
      id: 10,
      ano: "2026",
      mes: "10",
      valorLiquidoCentavos: 50000,
      descricao: "Freelance",
      origem: "manual",
    });
  });

  it("durante a leitura mostra Lendo comprovantes… e aria-disabled", async () => {
    let liberar: (v: unknown) => void = () => {};
    const presa = new Promise((r) => {
      liberar = r;
    });
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "renda_extra_listar") return { linhas: [], aConfirmar: [] };
      if (comando === "renda_extra_ler_pastas") return presa;
      return null;
    });
    const user = userEvent.setup();
    montar();
    await user.click(await screen.findByRole("button", { name: "Ler comprovantes agora" }));

    const botaoLer = await screen.findByRole("button", { name: "Lendo comprovantes…" });
    expect(botaoLer).toHaveAttribute("aria-disabled", "true");

    liberar({ gravados: 0, jaConhecidos: 0, naoLidos: [] });
  });

  it("salvar com valor vazio marca o campo Valor com aria-invalid, descrição acessível com o erro e foco nele", async () => {
    respostas([]);
    const user = userEvent.setup();
    montar();
    await user.click(await screen.findByRole("button", { name: "Adicionar renda extra" }));
    const campoDescricao = screen.getByLabelText("Descrição");
    const campoValor = screen.getByLabelText("Valor");
    await user.type(campoDescricao, "Freelance");
    await user.click(screen.getByRole("button", { name: "Salvar" }));

    expect(campoValor).toHaveAttribute("aria-invalid", "true");
    expect(campoValor).toHaveAccessibleDescription("Digite um valor maior que zero.");
    expect(campoValor).toHaveFocus();

    // o erro some ao editar o campo
    await user.type(campoValor, "100");
    expect(campoValor).not.toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("remover que falha não move o foco depois", async () => {
    const user = userEvent.setup();
    const queryClient = criarQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false } });
    const listaAtual = [MANUAL, COMPROVANTE];
    let resolverRefetch: ((v: unknown) => void) | null = null;
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "renda_extra_listar") {
        if (resolverRefetch) {
          return new Promise((resolve) => {
            resolverRefetch = () =>
              resolve({
                linhas: [{ ...MANUAL, valorLiquidoCentavos: 16000 }, COMPROVANTE],
                aConfirmar: [],
              });
          });
        }
        return { linhas: listaAtual, aConfirmar: [] };
      }
      if (comando === "renda_extra_desfazer") {
        resolverRefetch = () => {};
        throw new Error("falha ao desfazer");
      }
      return null;
    });
    montar({ queryClient });
    const botaoManual = await screen.findByRole("button", { name: "Remover Venda de teclado" });
    const botaoComprovante = await screen.findByRole("button", { name: "Remover pix-recebido" });

    await user.click(botaoManual);
    await waitFor(() => expect(avisarErroMock).toHaveBeenCalled());

    botaoComprovante.focus();
    expect(botaoComprovante).toHaveFocus();

    await act(async () => {
      resolverRefetch?.(null);
    });

    expect(await screen.findByText(/160,00/)).toBeInTheDocument();
    expect(botaoComprovante).toHaveFocus();
  });

  it("Esc com gravação em voo não fecha o formulário", async () => {
    const user = userEvent.setup();
    let liberar: (v: unknown) => void = () => {};
    const presa = new Promise((r) => {
      liberar = r;
    });
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "renda_extra_listar") return { linhas: [], aConfirmar: [] };
      if (comando === "renda_extra_adicionar_manual") return presa;
      return null;
    });
    montar();
    await user.click(await screen.findByRole("button", { name: "Adicionar renda extra" }));
    const campoDescricao = screen.getByLabelText("Descrição");
    const campoValor = screen.getByLabelText("Valor");
    await user.type(campoDescricao, "Consultoria");
    await user.type(campoValor, "200");

    await user.keyboard("{Enter}");
    await user.keyboard("{Escape}");

    expect(screen.getByLabelText("Descrição")).toBeInTheDocument();

    liberar({ id: 1, ano: "2026", mes: "10", valorLiquidoCentavos: 20000, descricao: "Consultoria", origem: "manual" });
  });

  it("Desfazer não duplica renda extra que já voltou", async () => {
    const user = userEvent.setup();
    const queryClient = criarQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false } });
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "renda_extra_listar") return { linhas: [MANUAL], aConfirmar: [] };
      if (comando === "renda_extra_desfazer") return null;
      return null;
    });
    montar({ queryClient });
    await user.click(await screen.findByRole("button", { name: "Remover Venda de teclado" }));
    await waitFor(() => expect(oferecerDesfazerMock).toHaveBeenCalled());

    const voltar = oferecerDesfazerMock.mock.calls[0][1];
    invokeCommandMock.mockClear();

    // A renda extra já voltou ao cache
    queryClient.setQueryData(["renda-extra", "2026", "10"], {
      linhas: [{ ...MANUAL, id: 99 }],
      aConfirmar: [],
    });

    await act(async () => {
      await voltar();
    });

    expect(avisarErroMock).toHaveBeenCalledWith("A renda extra já voltou; nada foi desfeito.");
    expect(invokeCommandMock).not.toHaveBeenCalledWith("renda_extra_adicionar_manual", expect.anything());
  });

  it("Desfazer da remoção confirma na tela", async () => {
    const user = userEvent.setup();
    let listaAtual = [MANUAL];
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "renda_extra_listar") return { linhas: listaAtual, aConfirmar: [] };
      if (comando === "renda_extra_desfazer") {
        listaAtual = [];
        return null;
      }
      if (comando === "renda_extra_adicionar_manual") {
        return MANUAL;
      }
      return null;
    });
    montar();
    await user.click(await screen.findByRole("button", { name: "Remover Venda de teclado" }));
    await waitFor(() => expect(oferecerDesfazerMock).toHaveBeenCalled());

    const voltar = oferecerDesfazerMock.mock.calls[0][1];
    await act(async () => {
      await voltar();
    });

    expect(avisarGravadoMock).toHaveBeenCalledWith("Renda extra «Venda de teclado» voltou.");
  });

  it("(B-ORC-9) protege Desfazer de remoção manual contra disparo duplo em voo", async () => {
    const user = userEvent.setup();
    let resolverVoltar: (v: unknown) => void = () => {};
    const promessa = new Promise((r) => {
      resolverVoltar = r;
    });
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "renda_extra_listar") return { linhas: [MANUAL], aConfirmar: [] };
      if (comando === "renda_extra_desfazer") return null;
      if (comando === "renda_extra_adicionar_manual") return promessa;
      return null;
    });
    montar();
    await user.click(await screen.findByRole("button", { name: "Remover Venda de teclado" }));
    await waitFor(() => expect(oferecerDesfazerMock).toHaveBeenCalled());

    const voltar = oferecerDesfazerMock.mock.calls[0][1];
    invokeCommandMock.mockClear();

    const p1 = voltar();
    const p2 = voltar();
    await act(async () => {
      await Promise.resolve();
    });

    const chamadas = invokeCommandMock.mock.calls.filter(([c]) => c === "renda_extra_adicionar_manual");
    expect(chamadas).toHaveLength(1);

    await act(async () => {
      resolverVoltar(MANUAL);
      await Promise.all([p1, p2]);
    });
    expect(avisarGravadoMock).toHaveBeenCalledTimes(1);
  });

  it("candidato do mês aparece em Para confirmar com o motivo", async () => {
    respostas([], {
      renda_extra_listar: {
        linhas: [],
        aConfirmar: [CANDIDATO_NOME, CANDIDATO_ENVIADO],
      },
    });
    montar();
    expect(await screen.findByRole("region", { name: "Receitas para confirmar" })).toBeInTheDocument();
    expect(screen.getByText("Para confirmar")).toBeInTheDocument();
    expect(screen.getByText("estorno loja.pdf")).toBeInTheDocument();
    expect(screen.getByText("O nome do arquivo indica receita.")).toBeInTheDocument();
    expect(screen.getByText("pix-enviado.pdf")).toBeInTheDocument();
    expect(
      screen.getByText("Comprovante de Pix enviado. Some só se for renda, e não transferência entre contas suas."),
    ).toBeInTheDocument();
    const camposValor = screen.getAllByLabelText("Valor");
    expect(camposValor[0]).toHaveValue("150,00");
    expect(camposValor[1]).toHaveValue("");
    expect(screen.getAllByRole("button", { name: /^Somar à receita/ })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: /^Não é receita/ })).toHaveLength(2);
  });

  it("Somar à receita envia o valor do campo e o item some", async () => {
    const user = userEvent.setup();
    let candidatos = [CANDIDATO_NOME];
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "renda_extra_listar") return { linhas: [], aConfirmar: candidatos };
      if (comando === "renda_extra_candidato_decidir") {
        candidatos = [];
        return null;
      }
      return null;
    });
    montar();
    expect(await screen.findByText("estorno loja.pdf")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Somar à receita/ }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("renda_extra_candidato_decidir", {
        id: 10,
        decisao: "somar",
        valorCentavos: 15000,
      });
      expect(screen.queryByText("estorno loja.pdf")).not.toBeInTheDocument();
    });
  });

  it("valor vazio mostra Informe o valor e não envia", async () => {
    const user = userEvent.setup();
    respostas([], {
      renda_extra_listar: {
        linhas: [],
        aConfirmar: [CANDIDATO_ENVIADO],
      },
    });
    montar();
    expect(await screen.findByText("pix-enviado.pdf")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Somar à receita/ }));
    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Informe o valor.");
    expect(invokeCommandMock).not.toHaveBeenCalledWith("renda_extra_candidato_decidir", expect.anything());
  });

  it("Não é receita recusa e o Desfazer reabre", async () => {
    const user = userEvent.setup();
    let candidatos = [CANDIDATO_NOME];
    invokeCommandMock.mockImplementation(async (comando: string, args?: unknown) => {
      if (comando === "renda_extra_listar") return { linhas: [], aConfirmar: candidatos };
      if (comando === "renda_extra_candidato_decidir") {
        const a = args as { id: number; decisao: string };
        if (a.decisao === "recusar") candidatos = [];
        if (a.decisao === "reabrir") candidatos = [CANDIDATO_NOME];
        return null;
      }
      return null;
    });
    montar();
    expect(await screen.findByText("estorno loja.pdf")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Não é receita/ }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("renda_extra_candidato_decidir", {
        id: 10,
        decisao: "recusar",
      });
      expect(oferecerDesfazerMock).toHaveBeenCalled();
    });
    const voltar = oferecerDesfazerMock.mock.calls[0][1];
    await act(async () => {
      await voltar();
    });
    expect(invokeCommandMock).toHaveBeenCalledWith("renda_extra_candidato_decidir", {
      id: 10,
      decisao: "reabrir",
    });
  });

  it("dois cliques em Somar enviam uma vez", async () => {
    const user = userEvent.setup();
    let liberar: (v: unknown) => void = () => {};
    const presa = new Promise((r) => {
      liberar = r;
    });
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "renda_extra_listar") return { linhas: [], aConfirmar: [CANDIDATO_NOME] };
      if (comando === "renda_extra_candidato_decidir") return presa;
      return null;
    });
    montar();
    const botao = await screen.findByRole("button", { name: /^Somar à receita/ });
    await user.click(botao);
    await user.click(botao);
    const chamadas = invokeCommandMock.mock.calls.filter((c) => c[0] === "renda_extra_candidato_decidir");
    expect(chamadas).toHaveLength(1);
    liberar(null);
  });

  it("candidatos de outros meses viram uma linha de aviso", async () => {
    respostas([], {
      renda_extra_listar: {
        linhas: [],
        aConfirmar: [CANDIDATO_OUTRO_MES],
      },
    });
    montar();
    expect(await screen.findByText("Há 1 para confirmar em outros meses: NOV/2026.")).toBeInTheDocument();
  });

  it("o resumo de Ler comprovantes agora inclui aConfirmar quando maior que zero", async () => {
    const user = userEvent.setup();
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "renda_extra_listar") return { linhas: [], aConfirmar: [] };
      if (comando === "renda_extra_ler_pastas")
        return { gravados: 1, jaConhecidos: 2, aConfirmar: 3, naoLidos: [] };
      return null;
    });
    montar();
    const botao = await screen.findByRole("button", { name: "Ler comprovantes agora" });
    await user.click(botao);
    expect(await screen.findByText("1 novo, 2 já conhecidos, 3 para confirmar, 0 sem valor lido")).toBeInTheDocument();
  });

  it("depois de somar o foco vai para o próximo item a confirmar", async () => {
    const user = userEvent.setup();
    let candidatos = [CANDIDATO_NOME, CANDIDATO_ENVIADO];
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "renda_extra_listar") return { linhas: [], aConfirmar: candidatos };
      if (comando === "renda_extra_candidato_decidir") {
        candidatos = [CANDIDATO_ENVIADO];
        return null;
      }
      return null;
    });
    montar();
    expect(await screen.findByText("estorno loja.pdf")).toBeInTheDocument();
    expect(screen.getByText("pix-enviado.pdf")).toBeInTheDocument();

    const botoesSomar = screen.getAllByRole("button", { name: /^Somar à receita/ });
    await user.click(botoesSomar[0]);

    await waitFor(() => {
      expect(screen.queryByText("estorno loja.pdf")).not.toBeInTheDocument();
      const proximoBotao = screen.getByRole("button", { name: /^Somar à receita/ });
      expect(proximoBotao).toHaveFocus();
    });
  });

  it("R1: decidir a última receita para confirmar devolve o foco ao trecho", async () => {
    const user = userEvent.setup();
    let candidatos = [CANDIDATO_NOME];
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "renda_extra_listar") return { linhas: [], aConfirmar: candidatos };
      if (comando === "renda_extra_candidato_decidir") {
        candidatos = [];
        return null;
      }
      return null;
    });
    montar({ abrir: false });
    expect(await screen.findByText("estorno loja.pdf")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Somar à receita/ }));
    await waitFor(() => expect(screen.getByRole("button", { expanded: false })).toHaveFocus());
  });

  it("R1: Tentar de novo que dá certo devolve o foco ao trecho", async () => {
    const user = userEvent.setup();
    let primeira = true;
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "renda_extra_listar") {
        if (primeira) {
          primeira = false;
          throw new Error("banco ocupado");
        }
        return { linhas: [], aConfirmar: [] };
      }
      return null;
    });
    montar({ abrir: false });
    const botaoTentar = await screen.findByRole("button", { name: "Tentar de novo" });
    await user.click(botaoTentar);
    await waitFor(() => expect(screen.getByRole("button", { expanded: false })).toHaveFocus());
  });

  it("R2: o total do trecho é mascarado ao ligar o modo privacidade", async () => {
    try {
      respostas([MANUAL, COMPROVANTE]);
      montar({ abrir: false });
      const botao = await screen.findByRole("button", { expanded: false });
      await waitFor(() => expect(botao.textContent).toContain("470,50"));
      act(() => definirOculto(true));
      expect(botao.textContent).not.toContain("470,50");
    } finally {
      act(() => definirOculto(false));
    }
  });

  it("(B2-ORC-4) Desfazer restaura renda extra manual mesmo quando há outra entrada igual no mês", async () => {
    const user = userEvent.setup();
    const aula1: LinhaRendaExtraDto = { ...MANUAL, id: 1, descricao: "Aula", valorLiquidoCentavos: 15000 };
    const aula2: LinhaRendaExtraDto = { ...MANUAL, id: 2, descricao: "Aula", valorLiquidoCentavos: 15000 };
    let listaAtual = [aula1, aula2];
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "renda_extra_listar") return { linhas: listaAtual, aConfirmar: [] };
      if (comando === "renda_extra_desfazer") {
        listaAtual = [aula2];
        return null;
      }
      if (comando === "renda_extra_adicionar_manual") {
        return { ...aula1, id: 3 };
      }
      return null;
    });
    montar();

    const botoes = await screen.findAllByRole("button", { name: /^Remover Aula/ });
    await user.click(botoes[0]);
    await waitFor(() => expect(oferecerDesfazerMock).toHaveBeenCalled());

    const voltar = oferecerDesfazerMock.mock.calls[0][1];
    invokeCommandMock.mockClear();

    await act(async () => {
      await voltar();
    });

    expect(avisarErroMock).not.toHaveBeenCalled();
    expect(invokeCommandMock).toHaveBeenCalledWith("renda_extra_adicionar_manual", {
      ano: "2026",
      mes: "10",
      valorCentavos: 15000,
      descricao: "Aula",
    });
  });

  it("(B2-ORC-4) remover duas entradas manuais iguais em sequência e desfazer ambas restaura as duas", async () => {
    const user = userEvent.setup();
    const aula1: LinhaRendaExtraDto = { ...MANUAL, id: 1, descricao: "Aula", valorLiquidoCentavos: 15000 };
    const aula2: LinhaRendaExtraDto = { ...MANUAL, id: 2, descricao: "Aula", valorLiquidoCentavos: 15000 };
    let listaAtual = [aula1, aula2];
    let proximoId = 3;
    invokeCommandMock.mockImplementation(async (comando: string, args?: { id?: number }) => {
      if (comando === "renda_extra_listar") return { linhas: listaAtual, aConfirmar: [] };
      if (comando === "renda_extra_desfazer") {
        listaAtual = listaAtual.filter((l) => l.id !== args?.id);
        return null;
      }
      if (comando === "renda_extra_adicionar_manual") {
        const criada = { ...aula1, id: proximoId++ };
        listaAtual = [...listaAtual, criada];
        return criada;
      }
      return null;
    });
    montar();

    const botoes1 = await screen.findAllByRole("button", { name: /^Remover Aula/ });
    await user.click(botoes1[0]);
    await waitFor(() => expect(oferecerDesfazerMock).toHaveBeenCalledTimes(1));

    const botao2 = await screen.findByRole("button", { name: "Remover Aula" });
    await user.click(botao2);
    await waitFor(() => expect(oferecerDesfazerMock).toHaveBeenCalledTimes(2));

    const voltar1 = oferecerDesfazerMock.mock.calls[0][1];
    const voltar2 = oferecerDesfazerMock.mock.calls[1][1];
    invokeCommandMock.mockClear();

    await act(async () => {
      await voltar2();
    });
    await act(async () => {
      await voltar1();
    });

    expect(avisarErroMock).not.toHaveBeenCalled();
    const adicoes = invokeCommandMock.mock.calls.filter(([c]) => c === "renda_extra_adicionar_manual");
    expect(adicoes).toHaveLength(2);
  });

  it("INT-ORC-P1: falha ao listar isola role=alert no parágrafo e Tentar de novo trava clique duplo com isFetching", async () => {
    let resolver: (v: unknown) => void = () => {};
    let chamadas = 0;
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "renda_extra_listar") {
        chamadas++;
        if (chamadas === 1) return { linhas: [MANUAL], aConfirmar: [] };
        if (chamadas === 2) throw new Error("banco ocupado");
        return new Promise((r) => {
          resolver = r;
        });
      }
      return null;
    });
    const queryClient = criarQueryClient();
    const user = userEvent.setup();
    montar({ queryClient });

    expect(await screen.findByText("Venda de teclado")).toBeInTheDocument();

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["renda-extra"] });
    });

    const alerta = await screen.findByRole("alert");
    expect(alerta.tagName).toBe("P");
    const botao = screen.getByRole("button", { name: "Tentar de novo" });
    expect(alerta).not.toContainElement(botao);

    await user.click(botao);
    const tentando = await screen.findByRole("button", { name: "Tentando…" });
    expect(tentando).toHaveAttribute("aria-disabled", "true");
    expect(tentando).toHaveAttribute("aria-busy", "true");
    await user.click(tentando);
    expect(chamadas).toBe(3);

    await act(async () => {
      resolver({ linhas: [], aConfirmar: [] });
    });
  });

  it("INT-ORC-P5: erro começando com 'Valor' maiúsculo marca aria-invalid e foca o campo Valor", async () => {
    const user = userEvent.setup();
    respostas([], { renda_extra_adicionar_manual: new Error("valor acima do limite") });
    montar();
    await user.click(await screen.findByRole("button", { name: "Adicionar renda extra" }));
    await user.type(screen.getByLabelText("Descrição"), "Bônus");
    await user.type(screen.getByLabelText("Valor"), "999999999");
    await user.click(screen.getByRole("button", { name: "Salvar" }));

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Valor acima do limite permitido.");
    const campoValor = screen.getByLabelText("Valor");
    expect(campoValor).toHaveAttribute("aria-invalid", "true");
    expect(campoValor).toHaveFocus();
  });

  it("INT-ORC-P6: remoção em voo mostra Removendo… com aria-disabled/aria-busy na linha e aria-busy nos inputs/botões em voo", async () => {
    const user = userEvent.setup();
    let resolverDesfazer: (v: unknown) => void = () => {};
    let resolverAdd: (v: unknown) => void = () => {};
    let resolverLer: (v: unknown) => void = () => {};
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "renda_extra_listar") return { linhas: [MANUAL, COMPROVANTE], aConfirmar: [] };
      if (comando === "renda_extra_desfazer") return new Promise((r) => { resolverDesfazer = r; });
      if (comando === "renda_extra_adicionar_manual") return new Promise((r) => { resolverAdd = r; });
      if (comando === "renda_extra_ler_pastas") return new Promise((r) => { resolverLer = r; });
      return null;
    });
    montar();

    const btnRemover = await screen.findByRole("button", { name: "Remover Venda de teclado" });
    await user.click(btnRemover);

    const linha = btnRemover.closest("li")!;
    expect(linha).toHaveAttribute("aria-busy", "true");
    expect(btnRemover).toHaveTextContent("Removendo…");
    expect(btnRemover).toHaveAttribute("aria-disabled", "true");
    expect(btnRemover).toHaveAttribute("aria-busy", "true");

    await act(async () => {
      resolverDesfazer(null);
    });
    await waitFor(() => expect(btnRemover).not.toHaveAttribute("aria-busy"));

    await user.click(screen.getByRole("button", { name: "Adicionar renda extra" }));
    const desc = screen.getByLabelText("Descrição");
    const val = screen.getByLabelText("Valor");
    await user.type(desc, "Freela");
    await user.type(val, "100");
    await user.click(screen.getByRole("button", { name: "Salvar" }));

    const btnSalvando = await screen.findByRole("button", { name: "Salvando…" });
    expect(btnSalvando).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Cancelar" })).toHaveAttribute("aria-disabled", "true");
    expect(desc).toHaveAttribute("aria-busy", "true");
    expect(val).toHaveAttribute("aria-busy", "true");

    await act(async () => {
      resolverAdd({ ...MANUAL, id: 9, descricao: "Freela" });
    });

    const btnLer = screen.getByRole("button", { name: "Ler comprovantes agora" });
    await user.click(btnLer);
    const btnLendo = await screen.findByRole("button", { name: "Lendo comprovantes…" });
    expect(btnLendo).toHaveAttribute("aria-busy", "true");

    await act(async () => {
      resolverLer({ gravados: 0, jaConhecidos: 0, naoLidos: [] });
    });
  });

  it("INT-ORC-P7: Enter repetido não envia; Esc em IME não fecha; clicar Adicionar com form aberto foca Descrição", async () => {
    const user = userEvent.setup();
    respostas([]);
    montar();
    const btnAdd = await screen.findByRole("button", { name: "Adicionar renda extra" });
    await user.click(btnAdd);

    const desc = screen.getByLabelText("Descrição");
    const val = screen.getByLabelText("Valor");
    await user.type(desc, "Aula");
    await user.type(val, "50");

    fireEvent.keyDown(val, { key: "Enter", repeat: true });
    expect(invokeCommandMock).not.toHaveBeenCalledWith("renda_extra_adicionar_manual", expect.anything());

    fireEvent.keyDown(val, { key: "Escape", isComposing: true });
    fireEvent.keyDown(val, { key: "Escape", keyCode: 229 });
    expect(screen.getByLabelText("Descrição")).toBeInTheDocument();

    btnAdd.focus();
    expect(desc).not.toHaveFocus();
    await user.click(btnAdd);
    expect(desc).toHaveFocus();
  });

  it("INT-ORC-P8: labels têm htmlFor, separadores · têm aria-hidden, e Remover homônimos desambiguam sem vazar valor sob privacidade", async () => {
    const user = userEvent.setup();
    const aula1: LinhaRendaExtraDto = { ...MANUAL, id: 1, descricao: "Aula", valorLiquidoCentavos: 15000 };
    const aula2: LinhaRendaExtraDto = { ...MANUAL, id: 2, descricao: "Aula", valorLiquidoCentavos: 25000 };
    respostas([aula1, aula2], {
      renda_extra_listar: { linhas: [aula1, aula2], aConfirmar: [CANDIDATO_NOME] },
    });
    montar({ abrir: false });

    const btnTrecho = await screen.findByRole("button", { expanded: true });
    const pontoTrecho = Array.from(btnTrecho.querySelectorAll('[aria-hidden="true"]')).find((el) =>
      el.textContent?.includes("·"),
    );
    expect(pontoTrecho).toBeTruthy();

    const botoesRemover = await screen.findAllByRole("button", { name: /^Remover Aula/ });
    expect(botoesRemover).toHaveLength(2);
    const label1 = botoesRemover[0].getAttribute("aria-label") ?? "";
    const label2 = botoesRemover[1].getAttribute("aria-label") ?? "";
    expect(label1).toMatch(/^Remover Aula/);
    expect(label2).toMatch(/^Remover Aula/);
    expect(label1).not.toBe(label2);

    const linha1 = botoesRemover[0].closest("li")!;
    const pontoLinha = Array.from(linha1.querySelectorAll('[aria-hidden="true"]')).find((el) =>
      el.textContent?.includes("·"),
    );
    expect(pontoLinha).toBeTruthy();

    try {
      act(() => definirOculto(true));
      const botoesPrivado = screen.getAllByRole("button", { name: /^Remover Aula/ });
      const p1 = botoesPrivado[0].getAttribute("aria-label") ?? "";
      const p2 = botoesPrivado[1].getAttribute("aria-label") ?? "";
      expect(p1).not.toBe(p2);
      expect(p1).not.toContain("150,00");
      expect(p2).not.toContain("250,00");
      expect(p1).not.toContain("R$");
      expect(p2).not.toContain("R$");
    } finally {
      act(() => definirOculto(false));
    }

    await user.click(screen.getByRole("button", { name: "Adicionar renda extra" }));
    expect(document.getElementById("renda-extra-descricao")?.closest("label")).toHaveAttribute(
      "for",
      "renda-extra-descricao",
    );
    expect(document.getElementById("renda-extra-valor")?.closest("label")).toHaveAttribute(
      "for",
      "renda-extra-valor",
    );
  });
});
