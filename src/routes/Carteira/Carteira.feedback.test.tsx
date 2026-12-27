import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { limparDesfazerPendente } from "@/lib/desfazerProtecao";
import type { PosicaoComCotacao, TipoAtivo } from "@/types/domain";
import { Carteira } from "./Carteira";

const { invokeCommandMock, toastMock, capacidadeAporteMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    dismiss: vi.fn(),
  },
  capacidadeAporteMock: vi.fn(() => ({ capacidadeAporteCentavos: 50_000, carregando: false })),
}));

vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@/hooks/useCapacidadeAporte", () => ({
  useCapacidadeAporteMesAtual: () => capacidadeAporteMock(),
}));

if (typeof ResizeObserver === "undefined") {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
}

const CLASSES = [
  { classe: "Renda Fixa", valorAtualCentavosBrl: 100, atualBp: 2000, alvoBp: 2000, desvioBp: 0 },
  { classe: "Ações BR", valorAtualCentavosBrl: 100, atualBp: 3000, alvoBp: 3000, desvioBp: 0 },
  { classe: "FIIs", valorAtualCentavosBrl: 100, atualBp: 2000, alvoBp: 2000, desvioBp: 0 },
  { classe: "Internacional", valorAtualCentavosBrl: 100, atualBp: 2000, alvoBp: 2000, desvioBp: 0 },
  { classe: "Cripto", valorAtualCentavosBrl: 100, atualBp: 1000, alvoBp: 1000, desvioBp: 0 },
];
const SUGESTAO = { classes: CLASSES, classePrioritaria: "Ações BR", valorSugeridoCentavos: 50_000 };

function posicao(ticker: string, tipo: TipoAtivo, valorBrl: number, extra: Partial<PosicaoComCotacao> = {}): PosicaoComCotacao {
  return {
    id: ticker,
    tipo,
    ticker,
    tickerGlobal: null,
    quantidadeMicros: 1_000_000,
    precoMedioCentavos: valorBrl,
    moeda: "BRL",
    precoAtualCentavos: valorBrl,
    valorAtualCentavos: valorBrl,
    valorAtualCentavosBrl: valorBrl,
    lucroPrejuizoCentavosBrl: 0,
    cotacaoObtidaEm: null,
    cotacaoFonteNome: null,
    cotacaoFonteUrl: null,
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
    ...extra,
  };
}

let posicoesRetornadas: PosicaoComCotacao[] = [];
let clienteDaRodada: QueryClient;

/** Devolve as posições como o backend: o patch já aplicado ao ativo editado. */
function aplicarPatch(args: { id: string; patch: { quantidadeMicros: number; precoMedioCentavos: number } }) {
  return posicoesRetornadas.map((p) => (p.id === args.id ? { ...p, ...args.patch } : p));
}

function renderizar(posicoes: PosicaoComCotacao[], rota = "/carteira") {
  posicoesRetornadas = posicoes;
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity },
      mutations: { retry: false },
    },
  });
  queryClient.setQueryData(["portfolio"], posicoes);
  clienteDaRodada = queryClient;
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[rota]}>
        <Carteira />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function abrirEditar(user: ReturnType<typeof userEvent.setup>, ticker = "PETR4") {
  await user.click(await screen.findByRole("button", { name: ticker }));
  await user.click(await screen.findByRole("button", { name: `Editar ${ticker}` }));
}

async function abrirVender(user: ReturnType<typeof userEvent.setup>, ticker = "PETR4") {
  await user.click(await screen.findByRole("button", { name: ticker }));
  await user.click(await screen.findByRole("button", { name: `Vender ${ticker}` }));
}

describe("Carteira — feedback, Desfazer e textos", () => {
  beforeEach(() => {
    posicoesRetornadas = [posicao("PETR4", "acao", 1_000)];
    capacidadeAporteMock.mockReturnValue({ capacidadeAporteCentavos: 50_000, carregando: false });
    invokeCommandMock.mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === "portfolio_listar") return posicoesRetornadas;
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      if (cmd === "portfolio_buscar_ativos") return [];
      if (cmd === "portfolio_ativo_criar") {
        return {
          ok: true,
          posicoes: [
            ...posicoesRetornadas,
            { ...posicao("VALE3", "acao", 2_550), id: "novo-id", quantidadeMicros: 10_000_000, precoMedioCentavos: 2_550 },
          ],
        };
      }
      if (cmd === "portfolio_ativo_vender") return { ok: true };
      if (cmd === "portfolio_ativo_atualizar") return { ok: true, posicoes: aplicarPatch(args) };
      if (cmd === "portfolio_ativo_remover") {
        posicoesRetornadas = posicoesRetornadas.filter((p) => p.id !== args?.id);
        return { ok: true, posicoes: posicoesRetornadas };
      }
      if (cmd === "portfolio_ativo_restaurar") return { ok: true, posicoes: posicoesRetornadas };
      if (cmd === "portfolio_atualizar_cotacoes") return { atualizados: 1, falhas: [], posicoes: [posicao("PETR4", "acao", 1_000)] };
      if (cmd === "portfolio_metas_salvar") return { ok: true, sugestao: SUGESTAO };
      return null;
    });
  });

  afterEach(() => {
    limparDesfazerPendente();
    invokeCommandMock.mockReset();
    toastMock.success.mockReset();
    toastMock.error.mockReset();
    toastMock.dismiss.mockReset();
  });

  // (a) U4/U5 · gravar bem chama toast.success
  it("(a) U4/U5 · gravar bem chama toast.success com duração e Desfazer quando aplicável", async () => {
    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    // 1. Novo ativo: duration 5000 e action Desfazer
    await user.click(await screen.findByRole("button", { name: /Mais opções|⋯/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Novo ativo" }));
    await user.type(screen.getByLabelText("Buscar ativo"), "VALE3");
    await user.tab();
    await user.type(screen.getByLabelText("Quantidade"), "10");
    await user.tab();
    await user.type(screen.getByLabelText(/Preço médio/), "25,50");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));

    expect(toastMock.success).toHaveBeenCalledWith(
      "VALE3 adicionado.",
      expect.objectContaining({
        duration: 5000,
        action: expect.objectContaining({ label: "Desfazer" }),
      }),
    );
  });

  // (b) U4 · erro persistente
  it("(b) U4 · Remover e Atualizar falhando chamam toast.error com duration: Infinity e closeButton: true", async () => {
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      if (cmd === "portfolio_ativo_remover") return { ok: false, erro: "ativo travado" };
      if (cmd === "portfolio_atualizar_cotacoes") throw new Error("falha de rede");
      return null;
    });

    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    // Atualizar falhando
    await user.click(screen.getByRole("button", { name: /Mais opções|⋯/ }));
    await user.click(await screen.findByRole("menuitem", { name: /Atualizar cotações/ }));
    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledWith(
        "Não foi possível atualizar as cotações. Confira a internet e tente de novo.",
        expect.objectContaining({
          id: "Não foi possível atualizar as cotações. Confira a internet e tente de novo.",
          duration: Infinity,
          closeButton: true,
        }),
      );
    });

    // Remover falhando
    await abrirEditar(user, "PETR4");
    await user.click(await screen.findByRole("button", { name: "Remover lançamento errado" }));
    await user.click(await screen.findByRole("button", { name: "Remover" }));
    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledWith(
        "Não foi possível remover PETR4. Tente de novo.",
        expect.objectContaining({
          id: "Não foi possível remover PETR4. Tente de novo.",
          duration: Infinity,
          closeButton: true,
        }),
      );
    });
  });

  it("(b.3) Remover com erro conhecido mostra mensagem traduzida", async () => {
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      if (cmd === "portfolio_ativo_remover") return { ok: false, erro: "ativo não encontrado" };
      return null;
    });

    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    await abrirEditar(user, "PETR4");
    await user.click(await screen.findByRole("button", { name: "Remover lançamento errado" }));
    await user.click(await screen.findByRole("button", { name: "Remover" }));
    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledWith(
        "Não foi possível remover PETR4. Esse ativo já foi removido. Feche e atualize a tela.",
        expect.objectContaining({
          id: "Não foi possível remover PETR4. Esse ativo já foi removido. Feche e atualize a tela.",
          duration: Infinity,
          closeButton: true,
        }),
      );
    });
  });

  it("(b.4) Remover com IPC rejeitando mostra fallback sem texto técnico", async () => {
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      if (cmd === "portfolio_ativo_remover") throw new Error("falha de rede");
      return null;
    });

    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    await abrirEditar(user, "PETR4");
    await user.click(await screen.findByRole("button", { name: "Remover lançamento errado" }));
    await user.click(await screen.findByRole("button", { name: "Remover" }));
    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledWith(
        "Não foi possível remover PETR4. Tente de novo.",
        expect.objectContaining({
          id: "Não foi possível remover PETR4. Tente de novo.",
          duration: Infinity,
          closeButton: true,
        }),
      );
    });
  });

  it("(b.2) duas falhas iguais passam o mesmo id ao toast.error para não empilhar", async () => {
    const { avisarErro } = await import("@/lib/feedback");
    avisarErro("Erro repetido");
    avisarErro("Erro repetido");

    expect(toastMock.error).toHaveBeenCalledTimes(2);
    expect(toastMock.error).toHaveBeenNthCalledWith(1, "Erro repetido", {
      id: "Erro repetido",
      duration: Infinity,
      closeButton: true,
    });
    expect(toastMock.error).toHaveBeenNthCalledWith(2, "Erro repetido", {
      id: "Erro repetido",
      duration: Infinity,
      closeButton: true,
    });
  });

  it("(b.2) falha parcial das cotações diz quantas atualizaram e quais falharam", async () => {
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      if (cmd === "portfolio_atualizar_cotacoes") {
        return { atualizados: 11, falhas: [{ ticker: "XPTO3" }], posicoes: [posicao("PETR4", "acao", 1_000)] };
      }
      return null;
    });

    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);
    await user.click(screen.getByRole("button", { name: /Mais opções|⋯/ }));
    await user.click(await screen.findByRole("menuitem", { name: /Atualizar cotações/ }));

    const mensagem = "11 cotações atualizadas; falharam: XPTO3. Tente de novo mais tarde.";
    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledWith(
        mensagem,
        expect.objectContaining({ id: mensagem, duration: Infinity, closeButton: true }),
      );
    });
  });

  // (c) U5 · Desfazer do Novo ativo
  it("(c) U5 · Desfazer do Novo ativo remove o id novo", async () => {
    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    await user.click(await screen.findByRole("button", { name: /Mais opções|⋯/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Novo ativo" }));
    await user.type(screen.getByLabelText("Buscar ativo"), "VALE3");
    await user.tab();
    await user.type(screen.getByLabelText("Quantidade"), "10");
    await user.tab();
    await user.type(screen.getByLabelText(/Preço médio/), "25,50");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));

    const chamadaToast = toastMock.success.mock.calls.find((chamada: any[]) => typeof chamada[0] === "string" && chamada[0].includes("VALE3"));
    expect(chamadaToast).toBeDefined();
    const opcoes = chamadaToast?.[1];
    expect(opcoes?.action?.label).toBe("Desfazer");

    // Ao clicar em Desfazer
    await opcoes.action.onClick();
    expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_remover", { id: "novo-id" });
  });

  // B-CAR-4 (14/11/2026): o Desfazer conferia por ticker e desistia se existisse outro lote do mesmo papel.
  it("(c.3) Desfazer da remoção restaura o lote mesmo com outro lote do mesmo ticker na carteira", async () => {
    const lote1 = { ...posicao("PETR4", "acao", 1_000), id: "petr4-lote-1" };
    const lote2 = { ...posicao("PETR4", "acao", 2_000), id: "petr4-lote-2" };
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return [lote1];
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      if (cmd === "portfolio_ativo_remover") return { ok: true, posicoes: [lote2] };
      if (cmd === "portfolio_ativo_restaurar") return { ok: true, posicoes: [lote1, lote2] };
      return null;
    });
    const user = userEvent.setup();
    renderizar([lote1]);

    await abrirEditar(user, "PETR4");
    await user.click(await screen.findByRole("button", { name: "Remover lançamento errado" }));
    await user.click(await screen.findByRole("button", { name: "Remover" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("PETR4 removido.", expect.anything()));
    const chamada = toastMock.success.mock.calls.find((c: any[]) => c[0] === "PETR4 removido.");

    await chamada?.[1].action.onClick();

    expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_restaurar", expect.anything());
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("(c.2) Desfazer do Novo ativo com mesmo ticker remove apenas o lote novo", async () => {
    const loteAntigo = { ...posicao("PETR4", "acao", 1_000), id: "petr4-lote-1" };
    const loteNovo = {
      ...posicao("PETR4", "acao", 2_000),
      id: "petr4-lote-2",
      quantidadeMicros: 10_000_000,
      precoMedioCentavos: 2_000,
    };

    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return [loteAntigo];
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      if (cmd === "portfolio_buscar_ativos") return [];
      if (cmd === "portfolio_ativo_criar") {
        return {
          ok: true,
          posicoes: [loteAntigo, loteNovo],
        };
      }
      if (cmd === "portfolio_ativo_remover") return { ok: true };
      return null;
    });

    const user = userEvent.setup();
    renderizar([loteAntigo]);

    await user.click(await screen.findByRole("button", { name: /Mais opções|⋯/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Novo ativo" }));
    await user.type(screen.getByLabelText("Buscar ativo"), "PETR4");
    await user.tab();
    await user.type(screen.getByLabelText("Quantidade"), "10");
    await user.tab();
    await user.type(screen.getByLabelText(/Preço médio/), "20,00");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));

    const chamadaToast = toastMock.success.mock.calls.find(
      (chamada: any[]) => typeof chamada[0] === "string" && chamada[0].includes("PETR4"),
    );
    expect(chamadaToast).toBeDefined();
    const opcoes = chamadaToast?.[1];
    expect(opcoes?.action?.label).toBe("Desfazer");

    await opcoes.action.onClick();
    expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_remover", { id: "petr4-lote-2" });
    expect(invokeCommandMock).not.toHaveBeenCalledWith("portfolio_ativo_remover", { id: "petr4-lote-1" });
  });

  // (d) U5 · Desfazer do Editar regrava valores anteriores e das metas restaura metas
  it("(d) U5 · Desfazer do Editar regrava quantidade e preço anteriores", async () => {
    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    await abrirEditar(user, "PETR4");
    const campoQtd = await screen.findByLabelText("Quantidade");
    await user.clear(campoQtd);
    await user.type(campoQtd, "20");
    await user.click(screen.getByRole("button", { name: "Salvar" }));

    const chamadaToast = toastMock.success.mock.calls.find((chamada: any[]) => typeof chamada[0] === "string" && chamada[0].includes("PETR4"));
    expect(chamadaToast).toBeDefined();
    const opcoes = chamadaToast?.[1];
    expect(opcoes?.action?.label).toBe("Desfazer");

    await opcoes.action.onClick();
    expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_atualizar", {
      id: "PETR4",
      patch: {
        quantidadeMicros: 1_000_000,
        precoMedioCentavos: 1_000,
      },
    });
  });

  it("(d.2) Desfazer do Editar mostra erro se falhar", async () => {
    invokeCommandMock.mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      if (cmd === "portfolio_buscar_ativos") return [];
      if (cmd === "portfolio_ativo_atualizar") {
        if (invokeCommandMock.mock.calls.filter(([c]) => c === "portfolio_ativo_atualizar").length === 1) {
          return { ok: true, posicoes: aplicarPatch(args) };
        }
        return { ok: false, erro: "falha ao desfazer", posicoes: [posicao("PETR4", "acao", 2_000)] };
      }
      return null;
    });

    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    await abrirEditar(user, "PETR4");
    const campoQtd = await screen.findByLabelText("Quantidade");
    await user.clear(campoQtd);
    await user.type(campoQtd, "20");
    await user.click(screen.getByRole("button", { name: "Salvar" }));

    const chamadaToast = toastMock.success.mock.calls.find(
      (chamada: any[]) => typeof chamada[0] === "string" && chamada[0].includes("PETR4"),
    );
    const opcoes = chamadaToast?.[1];

    await opcoes.action.onClick();

    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledWith(
        "Não foi possível desfazer. Tente editar de novo.",
        expect.anything(),
      );
    });
  });

  it("(d.4) Desfazer das metas mostra erro se a regravação falhar", async () => {
    let chamadasMetas = 0;
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      if (cmd === "portfolio_metas_salvar") {
        chamadasMetas += 1;
        return chamadasMetas === 1 ? { ok: true, sugestao: SUGESTAO } : { ok: false, erro: "banco travado" };
      }
      return null;
    });

    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    await user.click(await screen.findByRole("button", { name: /Mais opções|⋯/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Editar metas" }));
    for (const [classe, valor] of [["Renda Fixa", "25"], ["Ações BR", "25"]] as const) {
      const campo = await screen.findByLabelText(`Meta de ${classe} (%)`);
      await user.clear(campo);
      await user.type(campo, valor);
    }
    await user.click(screen.getByRole("button", { name: "Salvar metas" }));

    const opcoes = (await waitFor(() => {
      const chamada = toastMock.success.mock.calls.find((c: any[]) => c[0] === "Metas salvas.");
      expect(chamada).toBeDefined();
      return chamada?.[1];
    })) as any;
    await opcoes.action.onClick();

    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledWith(
        "Não foi possível desfazer. Edite as metas de novo.",
        expect.anything(),
      );
    });
  });

  it("(B-CAR-10) duplo clique no Desfazer de metas não dispara duas chamadas de reversão", async () => {
    let chamadasMetas = 0;
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return posicoesRetornadas;
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      if (cmd === "portfolio_metas_salvar") {
        chamadasMetas += 1;
        await new Promise((r) => setTimeout(r, 40));
        return { ok: true, sugestao: SUGESTAO };
      }
      return null;
    });

    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    await user.click(await screen.findByRole("button", { name: /Mais opções|⋯/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Editar metas" }));
    for (const [classe, valor] of [["Renda Fixa", "25"], ["Ações BR", "25"]] as const) {
      const campo = await screen.findByLabelText(`Meta de ${classe} (%)`);
      await user.clear(campo);
      await user.type(campo, valor);
    }
    await user.click(screen.getByRole("button", { name: "Salvar metas" }));

    const opcoes = (await waitFor(() => {
      const chamada = toastMock.success.mock.calls.find((c: any[]) => c[0] === "Metas salvas.");
      expect(chamada).toBeDefined();
      return chamada?.[1];
    })) as any;

    expect(chamadasMetas).toBe(1);

    await Promise.all([opcoes.action.onClick(), opcoes.action.onClick()]);

    expect(chamadasMetas).toBe(2);
  });

  it("(c.3) Desfazer do Novo ativo mostra erro se a remoção falhar", async () => {
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return posicoesRetornadas;
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      if (cmd === "portfolio_buscar_ativos") return [];
      if (cmd === "portfolio_ativo_criar") {
        return {
          ok: true,
          posicoes: [
            ...posicoesRetornadas,
            { ...posicao("VALE3", "acao", 2_550), id: "novo-id", quantidadeMicros: 10_000_000, precoMedioCentavos: 2_550 },
          ],
        };
      }
      if (cmd === "portfolio_ativo_remover") return { ok: false, erro: "banco travado", posicoes: posicoesRetornadas };
      return null;
    });

    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    await user.click(await screen.findByRole("button", { name: /Mais opções|⋯/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Novo ativo" }));
    await user.type(screen.getByLabelText("Buscar ativo"), "VALE3");
    await user.tab();
    await user.type(screen.getByLabelText("Quantidade"), "10");
    await user.tab();
    await user.type(screen.getByLabelText(/Preço médio/), "25,50");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));

    const opcoes = toastMock.success.mock.calls.find((c: any[]) => c[0] === "VALE3 adicionado.")?.[1];
    await opcoes.action.onClick();

    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledWith(
        "Não foi possível desfazer. Remova o ativo pela edição.",
        expect.anything(),
      );
    });
  });

  it("(d.3) Desfazer do Editar não regrava se a posição mudou depois da edição", async () => {
    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    await abrirEditar(user, "PETR4");
    const campoQtd = await screen.findByLabelText("Quantidade");
    await user.clear(campoQtd);
    await user.type(campoQtd, "20");
    await user.click(screen.getByRole("button", { name: "Salvar" }));

    const opcoes = toastMock.success.mock.calls.find(
      (chamada: any[]) => typeof chamada[0] === "string" && chamada[0].includes("PETR4"),
    )?.[1];
    expect(opcoes?.action?.label).toBe("Desfazer");

    // Uma venda parcial dentro dos 5 s muda a quantidade da posição.
    clienteDaRodada.setQueryData(["portfolio"], [posicao("PETR4", "acao", 1_000, { quantidadeMicros: 12_000_000 })]);
    invokeCommandMock.mockClear();

    await opcoes.action.onClick();

    expect(invokeCommandMock).not.toHaveBeenCalledWith("portfolio_ativo_atualizar", expect.anything());
    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledWith(
        "Esse ativo mudou depois da edição. Edite de novo se precisar.",
        expect.anything(),
      );
    });
  });

  // (e) U6 · textos da §6 por tela
  it("(e) U6 · textos da §6 em cada tela e estado", async () => {
    const user = userEvent.setup();

    // 1. Carteira vazia
    const renderVazia = renderizar([]);
    expect(await screen.findByText("Carteira vazia.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Adicionar primeiro ativo" })).toBeInTheDocument();
    renderVazia.unmount();

    // 2. Com ativos: botão Atualizar com aria-label
    renderizar([
      posicao("PETR4", "acao", 1_000),
      posicao("AAPL", "acao_us", 2_000, { moeda: "USD", valorAtualCentavosBrl: null }),
    ]);
    await user.click(screen.getByRole("button", { name: /Mais opções|⋯/ }));
    expect(await screen.findByRole("menuitem", { name: "Atualizar cotações" })).toBeInTheDocument();
    await user.keyboard("{Escape}");


    // 3. Sub-aba vazia
    await user.click(screen.getByRole("button", { name: /Renda Fixa/ }));
    expect(await screen.findByText("Sem ativos em Renda Fixa.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Adicionar ativo" })).toBeInTheDocument();

    // 4. Ativo sem câmbio
    await user.click(screen.getByRole("button", { name: /Internacional/ }));
    const semCambio = await screen.findByText("sem câmbio");
    expect(semCambio).toHaveAttribute("title", "Atualize as cotações para trazer o dólar do dia");

    // 5. Metas: Soma 100%: pode salvar.
    await user.click(await screen.findByRole("button", { name: /Mais opções|⋯/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Editar metas" }));
    expect(await screen.findByText("Soma 100%: pode salvar.")).toBeInTheDocument();

    // 6. Remover PETR4?
    await user.click(screen.getByRole("button", { name: "Todos os ativos" }));
    await abrirEditar(user, "PETR4");
    await user.click(await screen.findByRole("button", { name: "Remover lançamento errado" }));
    expect(await screen.findByRole("heading", { name: "Remover PETR4?" })).toBeInTheDocument();
    expect(
      screen.getByText("Apaga o ativo da carteira. Use só para lançamento errado. Se você vendeu, use Vender: guarda o preço e o resultado."),
    ).toBeInTheDocument();
  });

  // (f) U6 · mensagemErroCarteira traduz erros do backend
  it("(f) U6 · mensagemErroCarteira traduz mensagens do Rust", async () => {
    const modCaminho = "@/lib/mensagemErroCarteira";
    const { mensagemErroCarteira, traduzirErroCarteira } = (await import(/* @vite-ignore */ modCaminho)) as {
      mensagemErroCarteira(erro: string): string;
      traduzirErroCarteira(erro: string): string | null;
    };

    expect(traduzirErroCarteira("ticker ausente")).toBe("Digite ou escolha o ativo.");
    expect(traduzirErroCarteira("outro erro qualquer")).toBeNull();

    expect(mensagemErroCarteira("ticker ausente")).toBe("Digite ou escolha o ativo.");
    expect(mensagemErroCarteira("ticker longo demais")).toBe("Código do ativo longo demais. Confira o código digitado.");
    expect(mensagemErroCarteira("ticker com caractere inválido")).toBe(
      "Código do ativo com caractere inválido. Use apenas letras e números.",
    );
    expect(mensagemErroCarteira("tipo de ativo inválido")).toBe("Tipo de ativo inválido. Escolha um tipo da lista.");
    expect(mensagemErroCarteira("moeda inválida")).toBe("Moeda inválida. Escolha uma moeda suportada.");
    expect(mensagemErroCarteira("moeda não combina com o tipo")).toBe(
      "Esse tipo de ativo usa outra moeda. Escolha o tipo de novo.",
    );
    expect(mensagemErroCarteira("quantidade precisa ser maior que zero")).toBe("A quantidade precisa ser maior que zero.");
    expect(mensagemErroCarteira("quantidade acima do limite")).toBe("Valor acima do limite. Confira os zeros.");
    expect(mensagemErroCarteira("preço médio não pode ser negativo")).toBe(
      "O preço médio não pode ser negativo. Use 0 se não souber.",
    );
    expect(mensagemErroCarteira("preço médio acima do limite")).toBe("Valor acima do limite. Confira os zeros.");
    expect(mensagemErroCarteira("ativo não encontrado")).toBe("Esse ativo já foi removido. Feche e atualize a tela.");
    expect(mensagemErroCarteira("preço de venda não pode ser negativo")).toBe(
      "O preço de venda não pode ser negativo. Use 0 se não souber.",
    );
    expect(mensagemErroCarteira("preço de venda acima do limite")).toBe("Valor acima do limite. Confira os zeros.");
    expect(mensagemErroCarteira("quantidade vendida maior que a posição")).toBe(
      "A quantidade vendida é maior que a posição. Diminua e tente de novo.",
    );
    expect(mensagemErroCarteira("data da venda inválida")).toBe(
      "A data da venda não é válida. Confira o dia e a hora.",
    );
    expect(mensagemErroCarteira("informe uma meta para cada classe")).toBe(
      "Informe uma meta para cada classe. Preencha todos os campos.",
    );
    expect(mensagemErroCarteira("o ativo não está removido")).toBe(
      "Esse ativo não está removido. Atualize a tela.",
    );
    expect(mensagemErroCarteira("já existe um ativo com esse ticker")).toBe(
      "Já existe um ativo com esse código. Confira a carteira.",
    );
    expect(mensagemErroCarteira("o ativo está vinculado à B3")).toBe(
      "Esse ativo está ligado à B3. Para corrigir, importe a planilha da B3 de novo.",
    );
    expect(mensagemErroCarteira("a posição foi zerada por uma venda; desfaça a venda")).toBe(
      "A posição foi zerada por uma venda. Desfaça a venda.",
    );
    expect(mensagemErroCarteira("venda não encontrada")).toBe(
      "Venda não encontrada. Atualize a tela.",
    );
    expect(mensagemErroCarteira("venda já foi desfeita")).toBe(
      "Essa venda já foi desfeita. Atualize a tela.",
    );
    expect(mensagemErroCarteira("não é a última venda não desfeita")).toBe(
      "Só é possível desfazer a última venda do ativo. Desfaça as vendas mais recentes primeiro.",
    );
    expect(mensagemErroCarteira("posição mudou depois da venda")).toBe(
      "A posição mudou depois da venda. Ajuste a quantidade na edição do ativo.",
    );
    expect(mensagemErroCarteira("outro erro qualquer")).toBe("Não foi possível salvar. Tente de novo.");
  });

  describe("U9 · Desfazer de Remover e Vender", () => {
    it("Remover ativo controlado pela B3 mostra toast sem Desfazer", async () => {
      const user = userEvent.setup();
      const pos = posicao("PETR4", "acao", 1_000, { id: "petr4-1", controladoB3: false });
      renderizar([pos]);

      await abrirEditar(user, "PETR4");
      pos.controladoB3 = true;
      await user.click(await screen.findByRole("button", { name: "Remover lançamento errado" }));
      await user.click(await screen.findByRole("button", { name: "Remover" }));

      const chamadaToast = toastMock.success.mock.calls.find(
        (chamada: any[]) => typeof chamada[0] === "string" && chamada[0].includes("PETR4 removido."),
      );
      expect(chamadaToast).toBeDefined();
      expect(chamadaToast?.[0]).toBe("PETR4 removido.");
      const opcoes = chamadaToast?.[1];
      expect(opcoes?.action).toBeUndefined();
    });

    it("Vender ativo controlado pela B3 mostra toast sem Desfazer", async () => {
      const user = userEvent.setup();
      const pos = posicao("PETR4", "acao", 1_000, { id: "petr4-1", controladoB3: false });
      renderizar([pos]);

      invokeCommandMock.mockImplementation(async (cmd: string) => {
        if (cmd === "portfolio_listar") return [pos];
        if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
        if (cmd === "portfolio_ativo_vender") {
          return {
            ok: true,
            erro: null,
            posicoes: [],
            venda: {
              id: 88,
              resultadoRealizadoCentavos: 500,
              resultadoRealizadoCentavosBrl: 500,
              zerouPosicao: false,
            },
          };
        }
        return null;
      });

      await abrirVender(user, "PETR4");
      pos.controladoB3 = true;
      await screen.findByRole("heading", { name: "Vender PETR4" });
      await user.click(screen.getByRole("button", { name: "Registrar venda" }));

      const chamadaToast = toastMock.success.mock.calls.find(
        (chamada: any[]) => typeof chamada[0] === "string" && chamada[0].includes("Venda de PETR4 registrada"),
      );
      expect(chamadaToast).toBeDefined();
      const opcoes = chamadaToast?.[1];
      expect(opcoes?.action).toBeUndefined();
    });

    it("Remover mostra o toast com Desfazer e o clique restaura o ativo", async () => {
      const user = userEvent.setup();
      renderizar([posicao("PETR4", "acao", 1_000, { id: "petr4-1" })]);

      await abrirEditar(user, "PETR4");
      await user.click(await screen.findByRole("button", { name: "Remover lançamento errado" }));
      await user.click(await screen.findByRole("button", { name: "Remover" }));

      const chamadaToast = toastMock.success.mock.calls.find(
        (chamada: any[]) => typeof chamada[0] === "string" && chamada[0] === "PETR4 removido.",
      );
      expect(chamadaToast).toBeDefined();
      const opcoes = chamadaToast?.[1];
      expect(opcoes?.duration).toBe(5000);
      expect(opcoes?.action?.label).toBe("Desfazer");

      await opcoes.action.onClick();
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_restaurar", { id: "petr4-1" });
    });

    it("Vender mostra o toast com Desfazer e o clique desfaz a venda", async () => {
      const user = userEvent.setup();
      renderizar([posicao("PETR4", "acao", 1_000, { id: "petr4-1" })]);

      invokeCommandMock.mockImplementation(async (cmd: string) => {
        if (cmd === "portfolio_listar") return [posicao("PETR4", "acao", 1_000, { id: "petr4-1" })];
        if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
        if (cmd === "portfolio_ativo_vender") {
          return {
            ok: true,
            erro: null,
            posicoes: [],
            venda: {
              id: 88,
              resultadoRealizadoCentavos: 500,
              resultadoRealizadoCentavosBrl: 500,
              zerouPosicao: false,
            },
          };
        }
        if (cmd === "portfolio_venda_desfazer") {
          return { ok: true, erro: null, posicoes: [posicao("PETR4", "acao", 1_000, { id: "petr4-1" })] };
        }
        return null;
      });

      await abrirVender(user, "PETR4");
      await screen.findByRole("heading", { name: "Vender PETR4" });
      await user.click(screen.getByRole("button", { name: "Registrar venda" }));

      const chamadaToast = toastMock.success.mock.calls.find(
        (chamada: any[]) => typeof chamada[0] === "string" && chamada[0].includes("Venda de PETR4 registrada"),
      );
      expect(chamadaToast).toBeDefined();
      const opcoes = chamadaToast?.[1];
      expect(opcoes?.duration).toBe(5000);
      expect(opcoes?.action?.label).toBe("Desfazer");

      await opcoes.action.onClick();
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_venda_desfazer", { vendaId: 88 });
    });

    it("Desfazer com ok false mostra o erro traduzido e nao some em silencio", async () => {
      const user = userEvent.setup();
      renderizar([posicao("PETR4", "acao", 1_000, { id: "petr4-1" })]);

      invokeCommandMock.mockImplementation(async (cmd: string) => {
        if (cmd === "portfolio_listar") return [posicao("PETR4", "acao", 1_000, { id: "petr4-1" })];
        if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
        if (cmd === "portfolio_ativo_vender") {
          return {
            ok: true,
            erro: null,
            posicoes: [],
            venda: {
              id: 88,
              resultadoRealizadoCentavos: 500,
              resultadoRealizadoCentavosBrl: 500,
              zerouPosicao: false,
            },
          };
        }
        if (cmd === "portfolio_venda_desfazer") {
          return { ok: false, erro: "venda já foi desfeita", posicoes: [] };
        }
        return null;
      });

      await abrirVender(user, "PETR4");
      await screen.findByRole("heading", { name: "Vender PETR4" });
      await user.click(screen.getByRole("button", { name: "Registrar venda" }));

      const chamadaToast = toastMock.success.mock.calls.find(
        (c: any[]) => typeof c[0] === "string" && c[0].includes("Venda de PETR4"),
      );
      const opcoes = chamadaToast?.[1];

      await opcoes.action.onClick();

      await waitFor(() => {
        expect(toastMock.error).toHaveBeenCalledWith(
          "Essa venda já foi desfeita. Atualize a tela.",
          expect.objectContaining({ closeButton: true, duration: Infinity }),
        );
      });
    });

    it("cache mudou nos 5 s avisa e nao desfaz", async () => {
      const user = userEvent.setup();
      renderizar([posicao("PETR4", "acao", 1_000, { id: "petr4-1", quantidadeMicros: 10_000_000 })]);

      invokeCommandMock.mockImplementation(async (cmd: string) => {
        if (cmd === "portfolio_listar") return [posicao("PETR4", "acao", 1_000, { id: "petr4-1" })];
        if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
        if (cmd === "portfolio_ativo_vender") {
          return {
            ok: true,
            erro: null,
            posicoes: [],
            venda: {
              id: 88,
              resultadoRealizadoCentavos: 500,
              resultadoRealizadoCentavosBrl: 500,
              zerouPosicao: false,
            },
          };
        }
        return null;
      });

      await abrirVender(user, "PETR4");
      await screen.findByRole("heading", { name: "Vender PETR4" });
      await user.click(screen.getByRole("button", { name: "Registrar venda" }));

      const chamadaToast = toastMock.success.mock.calls.find(
        (c: any[]) => typeof c[0] === "string" && c[0].includes("Venda de PETR4"),
      );
      const opcoes = chamadaToast?.[1];

      // O cache muda antes de clicar em Desfazer
      clienteDaRodada.setQueryData(
        ["portfolio"],
        [posicao("PETR4", "acao", 1_000, { id: "petr4-1", quantidadeMicros: 99_000_000 })],
      );
      invokeCommandMock.mockClear();

      await opcoes.action.onClick();

      expect(invokeCommandMock).not.toHaveBeenCalledWith("portfolio_venda_desfazer", expect.anything());
      await waitFor(() => {
        expect(toastMock.error).toHaveBeenCalledWith(
          "A posição mudou depois da venda. Ajuste a quantidade na edição do ativo.",
          expect.anything(),
        );
      });
    });

    it("Remover: se a B3 trouxe o mesmo ticker nos 5 s, avisa e nao restaura", async () => {
      const user = userEvent.setup();
      renderizar([posicao("PETR4", "acao", 1_000, { id: "petr4-1" })]);

      await abrirEditar(user, "PETR4");
      await user.click(await screen.findByRole("button", { name: "Remover lançamento errado" }));
      await user.click(await screen.findByRole("button", { name: "Remover" }));

      const opcoes = toastMock.success.mock.calls.find(
        (c: any[]) => typeof c[0] === "string" && c[0].includes("removido"),
      )?.[1];

      // A importação da B3 recriou o ticker antes do clique: restaurar contaria a posição em dobro.
      // (Outro lote lançado à mão não impede mais: B-CAR-4, teste c.3.)
      clienteDaRodada.setQueryData(["portfolio"], [posicao("PETR4", "acao", 1_000, { id: "petr4-novo", controladoB3: true })]);
      invokeCommandMock.mockClear();

      await opcoes.action.onClick();

      expect(invokeCommandMock).not.toHaveBeenCalledWith("portfolio_ativo_restaurar", expect.anything());
      await waitFor(() => {
        expect(toastMock.error).toHaveBeenCalledWith("Esse ativo mudou depois da remoção.", expect.anything());
      });
    });

    describe("venda parcial", () => {
      async function venderMetade() {
        const user = userEvent.setup();
        renderizar([posicao("PETR4", "acao", 1_000, { id: "petr4-1" })]);
        invokeCommandMock.mockImplementation(async (cmd: string) => {
          if (cmd === "portfolio_listar") return [posicao("PETR4", "acao", 1_000, { id: "petr4-1" })];
          if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
          if (cmd === "portfolio_ativo_vender") {
            return {
              ok: true,
              erro: null,
              posicoes: [],
              venda: { id: 88, resultadoRealizadoCentavos: 0, resultadoRealizadoCentavosBrl: 0, zerouPosicao: false },
            };
          }
          if (cmd === "portfolio_venda_desfazer") return { ok: true, erro: null, posicoes: [] };
          return null;
        });
        await abrirVender(user, "PETR4");
        const campo = await screen.findByLabelText("Quantidade vendida");
        await user.clear(campo);
        await user.type(campo, "0,5");
        await user.click(screen.getByRole("button", { name: "Registrar venda" }));
        const opcoes = toastMock.success.mock.calls.find(
          (c: any[]) => typeof c[0] === "string" && c[0].includes("Venda de PETR4"),
        )?.[1];
        expect(opcoes).toBeDefined();
        return opcoes;
      }

      it("com a posicao como o esperado depois da venda, desfaz", async () => {
        const opcoes = await venderMetade();
        clienteDaRodada.setQueryData(
          ["portfolio"],
          [posicao("PETR4", "acao", 1_000, { id: "petr4-1", quantidadeMicros: 500_000 })],
        );

        await opcoes.action.onClick();

        expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_venda_desfazer", { vendaId: 88 });
      });

      it("com a quantidade diferente do esperado, avisa e nao desfaz", async () => {
        const opcoes = await venderMetade();
        clienteDaRodada.setQueryData(
          ["portfolio"],
          [posicao("PETR4", "acao", 1_000, { id: "petr4-1", quantidadeMicros: 700_000 })],
        );
        invokeCommandMock.mockClear();

        await opcoes.action.onClick();

        expect(invokeCommandMock).not.toHaveBeenCalledWith("portfolio_venda_desfazer", expect.anything());
        await waitFor(() => {
          expect(toastMock.error).toHaveBeenCalledWith(
            "A posição mudou depois da venda. Ajuste a quantidade na edição do ativo.",
            expect.anything(),
          );
        });
      });

      it("com o ativo fora do cache, avisa e nao desfaz", async () => {
        const opcoes = await venderMetade();
        clienteDaRodada.setQueryData(["portfolio"], []);
        invokeCommandMock.mockClear();

        await opcoes.action.onClick();

        expect(invokeCommandMock).not.toHaveBeenCalledWith("portfolio_venda_desfazer", expect.anything());
        await waitFor(() => {
          expect(toastMock.error).toHaveBeenCalledWith(
            "A posição mudou depois da venda. Ajuste a quantidade na edição do ativo.",
            expect.anything(),
          );
        });
      });

      it("com o preco medio diferente do esperado, avisa e nao desfaz", async () => {
        const opcoes = await venderMetade();
        clienteDaRodada.setQueryData(
          ["portfolio"],
          [posicao("PETR4", "acao", 1_000, { id: "petr4-1", quantidadeMicros: 500_000, precoMedioCentavos: 1_234 })],
        );
        invokeCommandMock.mockClear();

        await opcoes.action.onClick();

        expect(invokeCommandMock).not.toHaveBeenCalledWith("portfolio_venda_desfazer", expect.anything());
      });
    });

    it("Ctrl+Z dispara o mesmo Desfazer (teste de teclado com user-event)", async () => {
      const user = userEvent.setup();
      renderizar([posicao("PETR4", "acao", 1_000, { id: "petr4-1" })]);

      await abrirEditar(user, "PETR4");
      await user.click(await screen.findByRole("button", { name: "Remover lançamento errado" }));
      await user.click(await screen.findByRole("button", { name: "Remover" }));

      // Em vez de clicar no botão do toast, pressiona Ctrl+Z
      await user.keyboard("{Control>}z{/Control}");

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_restaurar", { id: "petr4-1" });
      });
    });

    it("Enter ou clique duplo no Desfazer chama uma vez (useRef, nunca isPending)", async () => {
      const user = userEvent.setup();
      renderizar([posicao("PETR4", "acao", 1_000, { id: "petr4-1" })]);

      await abrirEditar(user, "PETR4");
      await user.click(await screen.findByRole("button", { name: "Remover lançamento errado" }));
      await user.click(await screen.findByRole("button", { name: "Remover" }));

      const chamadaToast = toastMock.success.mock.calls.find(
        (c: any[]) => typeof c[0] === "string" && c[0].includes("removido"),
      );
      const opcoes = chamadaToast?.[1];

      // Simula duplo clique ou dois acionamentos rápidos
      const p1 = opcoes.action.onClick();
      const p2 = opcoes.action.onClick();
      await Promise.all([p1, p2]);

      const chamadasRestaurar = invokeCommandMock.mock.calls.filter(([cmd]) => cmd === "portfolio_ativo_restaurar");
      expect(chamadasRestaurar).toHaveLength(1);
    });
  });

  describe("B2-CAR-4 · Ctrl+Z unificado na pilha de Desfazer", () => {
    it("Ctrl+Z após criar ativo remove o ativo recém-criado", async () => {
      const user = userEvent.setup();
      renderizar([posicao("PETR4", "acao", 1_000)]);

      await user.click(await screen.findByRole("button", { name: /Mais opções|⋯/ }));
      await user.click(await screen.findByRole("menuitem", { name: "Novo ativo" }));
      await user.type(screen.getByLabelText("Buscar ativo"), "VALE3");
      await user.tab();
      await user.type(screen.getByLabelText("Quantidade"), "10");
      await user.tab();
      await user.type(screen.getByLabelText(/Preço médio/), "25,50");
      await user.click(screen.getByRole("button", { name: "Adicionar" }));

      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      invokeCommandMock.mockClear();

      await user.keyboard("{Control>}z{/Control}");

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_remover", { id: "novo-id" });
      });
    });

    it("Ctrl+Z após editar ativo regrava quantidade e preço anteriores", async () => {
      const user = userEvent.setup();
      renderizar([
        posicao("VALE3", "acao", 2_000, {
          id: "vale-1",
          quantidadeMicros: 10_000_000,
          precoMedioCentavos: 2_000,
        }),
      ]);

      await abrirEditar(user, "VALE3");
      const campoQtd = await screen.findByLabelText("Quantidade");
      await user.clear(campoQtd);
      await user.type(campoQtd, "20");
      await user.click(screen.getByRole("button", { name: "Salvar" }));

      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      invokeCommandMock.mockClear();

      await user.keyboard("{Control>}z{/Control}");

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_atualizar", {
          id: "vale-1",
          patch: {
            quantidadeMicros: 10_000_000,
            precoMedioCentavos: 2_000,
          },
        });
      });
    });

    it("remover PETR4 e depois editar VALE3: Ctrl+Z desfaz VALE3 e nunca restaura PETR4", async () => {
      const user = userEvent.setup();
      renderizar([
        posicao("PETR4", "acao", 1_000, { id: "petr4-1" }),
        posicao("VALE3", "acao", 2_000, {
          id: "vale-1",
          quantidadeMicros: 10_000_000,
          precoMedioCentavos: 2_000,
        }),
      ]);

      await abrirEditar(user, "PETR4");
      await user.click(await screen.findByRole("button", { name: "Remover lançamento errado" }));
      await user.click(await screen.findByRole("button", { name: "Remover" }));
      await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("PETR4 removido.", expect.anything()));

      await abrirEditar(user, "VALE3");
      const campoQtd = await screen.findByLabelText("Quantidade");
      await user.clear(campoQtd);
      await user.type(campoQtd, "20");
      await user.click(screen.getByRole("button", { name: "Salvar" }));

      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      invokeCommandMock.mockClear();

      await user.keyboard("{Control>}z{/Control}");

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_atualizar", {
          id: "vale-1",
          patch: {
            quantidadeMicros: 10_000_000,
            precoMedioCentavos: 2_000,
          },
        });
      });
      expect(invokeCommandMock).not.toHaveBeenCalledWith("portfolio_ativo_restaurar", expect.anything());
    });
  });
});

