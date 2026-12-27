import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { atalhoPorId } from "@/lib/atalhos";
import { desfazerUltima, limparDesfazerPendente } from "@/lib/desfazerProtecao";
import { Calculadoras } from "./Calculadoras";
import { descreverJuros } from "./descricoesSimulacao";
import type { SimulacaoNova, SimulacaoSalva } from "./historicoSimulacoes";
import { Recentes } from "./Recentes";
import { responderComando } from "./respostasDeTeste";

const { invokeMock, avisarErroMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  avisarErroMock: vi.fn(),
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeMock }));
vi.mock("@/lib/feedback", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/feedback")>();
  return {
    ...real,
    avisarErro: avisarErroMock,
  };
});

const DOIS_DIAS_MS = 2 * 86_400_000;

function simulacao(id: number, aporte: number, fixado: string | null = null): SimulacaoSalva {
  return {
    id,
    calculadora: "juros_compostos",
    entrada: { inicialCentavos: 0, aporteCentavos: aporte, taxaAnualBp: 1_000, meses: 240, inflacaoAnualBp: 450 },
    resultadoCentavos: 35_912_961,
    resultadoMeses: null,
    simuladoEm: new Date(Date.now() - DOIS_DIAS_MS).toISOString(),
    fixadoEm: fixado ? new Date().toISOString() : null,
    nome: fixado,
  };
}

/** Um Rust de mentira com o mesmo comportamento: fixadas primeiro, limpar só tira as recentes. */
function backend(inicial: SimulacaoSalva[]) {
  let linhas = [...inicial];
  const ordenar = () => [...linhas.filter((s) => s.fixadoEm), ...linhas.filter((s) => !s.fixadoEm)];
  const trocar = (id: number, mudanca: Partial<SimulacaoSalva>) => {
    linhas = linhas.map((s) => (s.id === id ? { ...s, ...mudanca } : s));
  };
  invokeMock.mockImplementation(async (comando: string, args: { id?: number; nome?: string; simulacao?: SimulacaoNova }) => {
    switch (comando) {
      case "calculadora_historico_listar":
        return ordenar();
      case "calculadora_historico_salvar":
        if (args.simulacao) {
          linhas = [
            {
              id: 99,
              ...args.simulacao,
              entrada: args.simulacao.entrada as Record<string, unknown>,
              simuladoEm: new Date().toISOString(),
              fixadoEm: null,
              nome: null,
            },
            ...linhas,
          ];
        }
        return;
      case "calculadora_historico_fixar":
      case "calculadora_historico_renomear":
        return trocar(args.id!, { nome: args.nome!, fixadoEm: new Date().toISOString() });
      case "calculadora_historico_desfixar":
        trocar(args.id!, { nome: null, fixadoEm: null });
        return true;
      case "calculadora_historico_apagar":
        linhas = linhas.filter((s) => s.id !== args.id);
        return true;
      case "calculadora_historico_limpar":
        linhas = linhas.filter((s) => s.fixadoEm);
        return 1;
      default:
        return responderComando(comando);
    }
  });
}

beforeEach(() => {
  invokeMock.mockReset();
  avisarErroMock.mockReset();
});

afterEach(() => {
  limparDesfazerPendente();
});

function abrir() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <Recentes calculadora="juros_compostos" descrever={descreverJuros} aoRestaurar={() => true} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Recentes" }));
}

const chamadas = (comando: string) => invokeMock.mock.calls.filter(([c]) => c === comando).map(([, a]) => a);

describe("Recentes — fixar cenário", () => {
  it("★ abre o nome sugerido; Esc cancela sem fechar a lista e devolve o foco à ★", async () => {
    backend([simulacao(1, 50_000)]);
    abrir();
    const estrela = await screen.findByRole("button", { name: /Fixar a simulação de há 2 dias/ });
    fireEvent.click(estrela);

    const campo = screen.getByRole("textbox", { name: "Nome do cenário" }) as HTMLInputElement;
    expect(campo.value.replace(/\s/g, " ")).toBe("R$ 500,00/mês · 10% a.a. · 20 anos");
    expect(document.activeElement).toBe(campo);
    fireEvent.keyDown(campo, { key: "Escape" });

    expect(screen.queryByRole("textbox", { name: "Nome do cenário" })).toBeNull();
    expect(screen.getByRole("list", { name: "Simulações recentes" })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(estrela));
    expect(chamadas("calculadora_historico_fixar")).toHaveLength(0);
  });

  it("Enter fixa com o nome aparado, o item sobe para Fixados e recebe o foco", async () => {
    backend([simulacao(1, 50_000)]);
    abrir();
    expect(await screen.findByText(/Nenhum cenário fixado/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: /Fixar a simulação/ }));
    const campo = screen.getByRole("textbox", { name: "Nome do cenário" });
    fireEvent.change(campo, { target: { value: "  Aposentadoria  " } });
    fireEvent.keyDown(campo, { key: "Enter" });

    const fixados = await screen.findByRole("list", { name: "Cenários fixados" });
    const item = within(fixados).getByRole("button", { name: /^Aposentadoria/ });
    expect(chamadas("calculadora_historico_fixar")).toEqual([{ id: 1, nome: "Aposentadoria" }]);
    await waitFor(() => expect(document.activeElement).toBe(item));
    expect(screen.getByText(/Nada por aqui ainda/)).toBeTruthy();
  });

  it("nome vazio não vai ao Rust e explica o porquê", async () => {
    backend([simulacao(1, 50_000)]);
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: /Fixar a simulação/ }));
    const campo = screen.getByRole("textbox", { name: "Nome do cenário" });
    fireEvent.change(campo, { target: { value: "   " } });
    fireEvent.keyDown(campo, { key: "Enter" });

    expect(screen.getByRole("alert").textContent).toBe("Dê um nome ao cenário.");
    expect(chamadas("calculadora_historico_fixar")).toHaveLength(0);
  });

  it("desfixar devolve a simulação a Recentes", async () => {
    backend([simulacao(1, 50_000, "Plano A")]);
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Desfixar o cenário Plano A" }));

    const recentes = await screen.findByRole("list", { name: "Simulações recentes" });
    expect(within(recentes).getByRole("button", { name: /Fixar a simulação/ })).toBeTruthy();
    expect(chamadas("calculadora_historico_desfixar")).toEqual([{ id: 1 }]);
    expect(screen.getByText(/Nenhum cenário fixado/)).toBeTruthy();
  });

  it("apagar um fixado pede confirmação; Cancelar não apaga", async () => {
    backend([simulacao(1, 50_000, "Plano A")]);
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Apagar o cenário Plano A" }));
    const confirmar = screen.getByRole("group", { name: /Confirmar apagar o cenário Plano A/ });
    fireEvent.click(within(confirmar).getByRole("button", { name: "Cancelar" }));
    expect(chamadas("calculadora_historico_apagar")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Apagar o cenário Plano A" }));
    fireEvent.click(within(screen.getByRole("group", { name: /Confirmar apagar/ })).getByRole("button", { name: "Apagar" }));
    await waitFor(() => expect(chamadas("calculadora_historico_apagar")).toEqual([{ id: 1 }]));
  });

  it("limpar recentes avisa que os fixados ficam e os preserva", async () => {
    backend([simulacao(1, 50_000, "Plano A"), simulacao(2, 60_000)]);
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Limpar recentes" }));
    const confirmar = screen.getByRole("group", { name: "Confirmar limpeza" });
    expect(confirmar.textContent).toContain("Apagar a simulação recente? Os fixados ficam.");
    fireEvent.click(within(confirmar).getByRole("button", { name: "Apagar" }));

    expect(await screen.findByText(/Nada por aqui ainda/)).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "Cenários fixados" })).getByText("Plano A")).toBeTruthy();
  });

  it("com o teto de fixados cheio, a ★ avisa e não abre o nome", async () => {
    const cheios = Array.from({ length: 30 }, (_, i) => simulacao(100 + i, 1_000 + i, `Cenário ${i}`));
    backend([...cheios, simulacao(1, 50_000)]);
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: /Fixar a simulação/ }));

    expect(screen.getByRole("status").textContent).toContain("Limite de 30 fixados");
    expect(screen.queryByRole("textbox", { name: "Nome do cenário" })).toBeNull();
  });

  it("B-CALC-6: clique duplo rápido em Desfixar chama o IPC uma única vez", async () => {
    backend([simulacao(1, 50_000, "Plano A")]);
    abrir();
    const botao = await screen.findByRole("button", { name: "Desfixar o cenário Plano A" });
    fireEvent.click(botao);
    fireEvent.click(botao);

    await waitFor(() => expect(screen.queryByRole("button", { name: "Desfixar o cenário Plano A" })).toBeNull());
    expect(chamadas("calculadora_historico_desfixar")).toEqual([{ id: 1 }]);
  });

  // decisão I-CALC-1 de 16/11/2026: Enter em CampoNome ignora composição de IME (isComposing e 229)
  it("I-CALC-1: Enter durante composição do IME (isComposing ou keyCode 229) não salva o nome do cenário", async () => {
    backend([simulacao(1, 50_000)]);
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: /Fixar a simulação/ }));
    const campo = screen.getByRole("textbox", { name: "Nome do cenário" });

    fireEvent.keyDown(campo, { key: "Enter", isComposing: true });
    fireEvent.keyDown(campo, { key: "Enter", keyCode: 229 });
    await new Promise((r) => setTimeout(r, 0));

    expect(chamadas("calculadora_historico_fixar")).toHaveLength(0);
    expect(screen.getByRole("textbox", { name: "Nome do cenário" })).toBeInTheDocument();
  });

  // decisão I-CALC-3 de 16/11/2026: trocar entre Renomear e Apagar preserva o foco no controle novo, e clicar de novo no botão expandido recolhe
  it("I-CALC-3: trocar entre Renomear e Apagar mantém o foco no controle que abriu, e clicar de novo no botão expandido recolhe", async () => {
    backend([simulacao(1, 50_000, "Plano A"), simulacao(2, 60_000)]);
    abrir();

    const lapis = await screen.findByRole("button", { name: "Renomear o cenário Plano A" });
    const lixeira = screen.getByRole("button", { name: "Apagar o cenário Plano A" });
    expect(lixeira).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(lapis);
    expect(screen.getByRole("textbox", { name: "Nome do cenário" })).toHaveFocus();

    fireEvent.click(lixeira);
    expect(lixeira).toHaveAttribute("aria-expanded", "true");
    const confirmar = screen.getByRole("group", { name: "Confirmar apagar o cenário Plano A" });
    expect(within(confirmar).getByRole("button", { name: "Cancelar" })).toHaveFocus();

    fireEvent.click(lapis);
    expect(screen.getByRole("textbox", { name: "Nome do cenário" })).toHaveFocus();

    fireEvent.click(lapis);
    expect(screen.queryByRole("textbox", { name: "Nome do cenário" })).toBeNull();
    await waitFor(() => expect(lapis).toHaveFocus());

    const estrela = screen.getByRole("button", { name: /Fixar a simulação/ });
    fireEvent.click(estrela);
    expect(screen.getByRole("textbox", { name: "Nome do cenário" })).toHaveFocus();
    fireEvent.click(estrela);
    expect(screen.queryByRole("textbox", { name: "Nome do cenário" })).toBeNull();
    await waitFor(() => expect(estrela).toHaveFocus());
  });

  // decisão I-CALC-4 de 16/11/2026: apagar simulação recente e desfixar cenário oferecem Desfazer (5 s + Ctrl+Z)
  it("I-CALC-4: apagar simulação recente e desfixar cenário permitem desfazer (Ctrl+Z) e o atalho menciona Calculadoras", async () => {
    limparDesfazerPendente();
    const rec = simulacao(2, 60_000);
    backend([simulacao(1, 50_000, "Plano A"), rec]);
    abrir();

    fireEvent.click(await screen.findByRole("button", { name: /Apagar a simulação/ }));
    await waitFor(() => expect(chamadas("calculadora_historico_apagar")).toEqual([{ id: 2 }]));
    expect(desfazerUltima()).toBe(true);
    await waitFor(() =>
      expect(chamadas("calculadora_historico_salvar")).toEqual([
        {
          simulacao: {
            calculadora: "juros_compostos",
            entrada: rec.entrada,
            resultadoCentavos: rec.resultadoCentavos,
            resultadoMeses: rec.resultadoMeses,
          },
        },
      ]),
    );

    fireEvent.click(await screen.findByRole("button", { name: "Desfixar o cenário Plano A" }));
    await waitFor(() => expect(chamadas("calculadora_historico_desfixar")).toEqual([{ id: 1 }]));
    expect(desfazerUltima()).toBe(true);
    await waitFor(() => expect(chamadas("calculadora_historico_fixar")).toEqual([{ id: 1, nome: "Plano A" }]));

    expect(atalhoPorId("desfazer").descricao).toContain("Calculadoras");
  });

  // decisão I-CALC-6 de 16/11/2026: erros técnicos de SQLite/IPC no histórico mostram frase simples sem vazar detalhe interno
  it("I-CALC-6: falha técnica do banco em Recentes mostra mensagem simples e preserva validações de negócio", async () => {
    invokeMock.mockImplementation(async (comando: string) => {
      if (comando === "calculadora_historico_listar") return [simulacao(1, 50_000, "Plano A")];
      if (comando === "calculadora_historico_desfixar") {
        throw new Error("histórico: desfixar cenário: database is locked");
      }
      if (comando === "calculadora_historico_renomear") {
        throw new Error("Esse cenário não está mais fixado.");
      }
      throw new Error(`comando inesperado: ${comando}`);
    });
    abrir();

    fireEvent.click(await screen.findByRole("button", { name: "Desfixar o cenário Plano A" }));
    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Não foi possível atualizar o histórico agora. Tente de novo.");
    expect(alerta.textContent).not.toContain("database is locked");
    expect(alerta.textContent).not.toContain("histórico:");

    fireEvent.click(screen.getByRole("button", { name: "Renomear o cenário Plano A" }));
    const campo = screen.getByRole("textbox", { name: "Nome do cenário" });
    fireEvent.change(campo, { target: { value: "Plano B" } });
    fireEvent.keyDown(campo, { key: "Enter" });
    await waitFor(() =>
      expect(screen.getAllByRole("alert").some((el) => el.textContent?.includes("Esse cenário não está mais fixado."))).toBe(true),
    );
  });

  // decisão I-CALC-7 de 16/11/2026: ações de item em Recentes visíveis sem hover (sem opacity-0) e com motion-reduce:transition-none
  it("I-CALC-7: botões de ação de Fixados e Recentes ficam visíveis sem hover (sem opacity-0) e respeitam motion-reduce", async () => {
    backend([simulacao(1, 50_000, "Plano A"), simulacao(2, 60_000)]);
    abrir();

    const estrela = await screen.findByRole("button", { name: /Fixar a simulação/ });
    const grupoRecente = estrela.parentElement as HTMLElement;
    expect(grupoRecente.className).not.toContain("opacity-0");
    expect(grupoRecente.className).toContain("opacity-70");
    expect(grupoRecente.className).toContain("motion-reduce:transition-none");

    const lapis = screen.getByRole("button", { name: "Renomear o cenário Plano A" });
    const grupoFixado = lapis.parentElement as HTMLElement;
    expect(grupoFixado.className).not.toContain("opacity-0");
    expect(grupoFixado.className).toContain("opacity-70");
    expect(grupoFixado.className).toContain("motion-reduce:transition-none");
  });

  // decisão B-CALC-7 de 18/11/2026: Calculadoras monta useCtrlZDesfazer para que Ctrl+Z restaure simulações apagadas
  it("B-CALC-7: teclar Ctrl+Z com Calculadoras montada desfaz a exclusão de simulação recente pelo teclado", async () => {
    limparDesfazerPendente();
    const rec = simulacao(2, 60_000);
    backend([rec]);
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={cliente}>
        <MemoryRouter initialEntries={["/calculadoras?aba=juros-compostos"]}>
          <Calculadoras />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Recentes" }));
    fireEvent.click(await screen.findByRole("button", { name: /Apagar a simulação/ }));
    await waitFor(() => expect(chamadas("calculadora_historico_apagar")).toEqual([{ id: 2 }]));

    // Emite Ctrl+Z no window
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    await waitFor(() =>
      expect(chamadas("calculadora_historico_salvar")).toEqual([
        {
          simulacao: {
            calculadora: "juros_compostos",
            entrada: rec.entrada,
            resultadoCentavos: rec.resultadoCentavos,
            resultadoMeses: rec.resultadoMeses,
          },
        },
      ]),
    );
  });

  // decisão B-CALC-8 de 18/11/2026: rejeição no desfazer de simulação ou fixação avisa erro sem unhandled rejection
  it("B-CALC-8: rejeição do backend ao desfazer desfixar trata erro com avisarErro", async () => {
    limparDesfazerPendente();
    backend([simulacao(1, 50_000, "Plano A")]);
    abrir();

    fireEvent.click(await screen.findByRole("button", { name: "Desfixar o cenário Plano A" }));
    await waitFor(() => expect(chamadas("calculadora_historico_desfixar")).toEqual([{ id: 1 }]));

    invokeMock.mockImplementation(async (comando: string) => {
      if (comando === "calculadora_historico_fixar") {
        throw new Error("histórico: fixar cenário: database is locked");
      }
      return responderComando(comando);
    });

    expect(desfazerUltima()).toBe(true);

    await waitFor(() => {
      expect(avisarErroMock).toHaveBeenCalledWith("Não foi possível atualizar o histórico agora. Tente de novo.");
    });
  });

  // decisão B-CALC-9 de 18/11/2026: desfazer desfixação não sobrescreve cenário se ele já estiver fixado
  it("B-CALC-9: desfazer desfixar não sobrescreve se o cenário já estiver fixado no cache", async () => {
    limparDesfazerPendente();
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    backend([simulacao(1, 50_000, "Plano A")]);
    render(
      <QueryClientProvider client={cliente}>
        <Recentes calculadora="juros_compostos" descrever={descreverJuros} aoRestaurar={() => true} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Recentes" }));

    fireEvent.click(await screen.findByRole("button", { name: "Desfixar o cenário Plano A" }));
    await waitFor(() => expect(chamadas("calculadora_historico_desfixar")).toEqual([{ id: 1 }]));

    // Simula que no cache o item foi re-fixado com outro nome antes do desfazer
    cliente.setQueryData(["calculadora-historico", "juros_compostos"], [simulacao(1, 50_000, "Plano B")]);

    expect(desfazerUltima()).toBe(true);

    await waitFor(() => {
      expect(avisarErroMock).toHaveBeenCalledWith("Esse cenário já está fixado.");
    });
    expect(chamadas("calculadora_historico_fixar")).toEqual([]);
  });

  // decisão B-CALC-14 de 18/11/2026: erro ao listar simulações não exibe textos de lista vazia ("Nenhum cenário fixado" / "Nada por aqui ainda")
  it("B-CALC-14: erro de listagem sem cache mostra apenas o alerta de erro, sem mensagem de lista vazia", async () => {
    invokeMock.mockImplementation(async (comando: string) => {
      if (comando === "calculadora_historico_listar") {
        throw new Error("histórico: listar: database is locked");
      }
      return responderComando(comando);
    });
    abrir();

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Não foi possível atualizar o histórico agora. Tente de novo.");
    expect(screen.queryByText(/Nenhum cenário fixado/)).toBeNull();
    expect(screen.queryByText(/Nada por aqui ainda/)).toBeNull();
  });

  // decisão D-CALC-6 e D-CALC-7 de 18/11/2026: ações com gap-1, alvos >= 24px no compacto (size-7/min-h-7) sem colchetes e foco ring-cta/60
  it("D-CALC-6/D-CALC-7: ações de Recentes têm gap-1, alvo compatível com modo compacto (>= 24px) e anel ring-cta/60", async () => {
    backend([simulacao(1, 50_000, "Plano A"), simulacao(2, 60_000)]);
    abrir();

    const estrela = await screen.findByRole("button", { name: /Fixar a simulação/ });
    const lapis = screen.getByRole("button", { name: "Renomear o cenário Plano A" });
    expect(estrela.parentElement?.className).toContain("gap-1");
    expect(lapis.parentElement?.className).toContain("gap-1");
    for (const botao of [estrela, lapis]) {
      expect(botao.className).toContain("size-7");
      expect(botao.className).not.toContain("min-h-[24px]");
      expect(botao.className).toContain("focus-visible:ring-cta/60");
    }
    const gatilho = screen.getByRole("button", { name: "Recentes" });
    expect(gatilho.className).not.toContain("min-h-[24px]");
    expect(gatilho.className).toContain("focus-visible:ring-cta/60");
  });

  // decisão H-CALC-3 de 18/11/2026: aviso de teto de 30 fixados some assim que um cenário é desfixado na mesma abertura
  it("H-CALC-3: aviso de teto de 30 fixados desaparece ao desfixar um cenário sem fechar o popover", async () => {
    const fixados = Array.from({ length: 30 }, (_, i) => simulacao(i + 1, 50_000 + i * 100, `Plano ${i + 1}`));
    backend([...fixados, simulacao(31, 90_000)]);
    abrir();

    fireEvent.click(await screen.findByRole("button", { name: /Fixar a simulação/ }));
    expect(await screen.findByText(/Limite de 30 fixados nesta calculadora/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Desfixar o cenário Plano 1" }));
    await waitFor(() => expect(screen.queryByText(/Limite de 30 fixados nesta calculadora/)).toBeNull());
  });

  it("B2-CALC-1: desfazer após desfixar funciona quando o popover Recentes é fechado antes do refetch", async () => {
    limparDesfazerPendente();
    let chamadasListar = 0;
    let resolverDesfixar: ((v: boolean) => void) | undefined;
    invokeMock.mockImplementation((comando: string) => {
      if (comando === "calculadora_historico_listar") {
        chamadasListar += 1;
        return Promise.resolve([simulacao(1, 50_000, "Plano A")]);
      }
      if (comando === "calculadora_historico_desfixar") {
        return new Promise<boolean>((resolve) => {
          resolverDesfixar = resolve;
        });
      }
      if (comando === "calculadora_historico_fixar") return Promise.resolve();
      return responderComando(comando);
    });

    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Desfixar o cenário Plano A" }));
    await waitFor(() => expect(resolverDesfixar).toBeDefined());
    // Fecha o popover (desmonta ListaRecentes) antes da resposta do desfixar: invalidateQueries não refaz listar sem observadores
    fireEvent.click(screen.getByRole("button", { name: "Fechar" }));
    resolverDesfixar!(true);

    await waitFor(() => expect(desfazerUltima()).toBe(true));

    await waitFor(() => expect(chamadas("calculadora_historico_fixar")).toEqual([{ id: 1, nome: "Plano A" }]));
    expect(avisarErroMock).not.toHaveBeenCalled();
    expect(chamadasListar).toBe(1);
  });

  it("B2-CALC-1: desfazer após desfixar funciona enquanto o refetch de listar ainda está em voo", async () => {
    limparDesfazerPendente();
    let chamadasListar = 0;
    invokeMock.mockImplementation((comando: string) => {
      if (comando === "calculadora_historico_listar") {
        chamadasListar += 1;
        if (chamadasListar === 1) return Promise.resolve([simulacao(1, 50_000, "Plano A")]);
        return new Promise(() => {});
      }
      if (comando === "calculadora_historico_desfixar") return Promise.resolve(true);
      if (comando === "calculadora_historico_fixar") return Promise.resolve();
      return responderComando(comando);
    });

    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Desfixar o cenário Plano A" }));
    await waitFor(() => expect(chamadas("calculadora_historico_desfixar")).toEqual([{ id: 1 }]));

    expect(desfazerUltima()).toBe(true);
    await waitFor(() => expect(chamadas("calculadora_historico_fixar")).toEqual([{ id: 1, nome: "Plano A" }]));
    expect(avisarErroMock).not.toHaveBeenCalled();
  });

  it("INT-CALC-R2: digitar limpa erro local/servidor em CampoNome e trocar para Apagar reseta erro de renomear", async () => {
    invokeMock.mockImplementation(async (comando: string) => {
      if (comando === "calculadora_historico_listar") return [simulacao(1, 50_000, "Plano A")];
      if (comando === "calculadora_historico_renomear") throw new Error("Esse cenário não está mais fixado.");
      return responderComando(comando);
    });
    abrir();

    fireEvent.click(await screen.findByRole("button", { name: "Renomear o cenário Plano A" }));
    const campo = screen.getByRole("textbox", { name: "Nome do cenário" });

    // Erro local (nome vazio) limpa ao digitar
    fireEvent.change(campo, { target: { value: "   " } });
    fireEvent.keyDown(campo, { key: "Enter" });
    expect(screen.getByRole("alert")).toHaveTextContent("Dê um nome ao cenário.");
    expect(campo).toHaveAttribute("aria-invalid", "true");

    fireEvent.change(campo, { target: { value: "A" } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(campo).toHaveAttribute("aria-invalid", "false");

    // Erro do servidor limpa ao digitar
    fireEvent.keyDown(campo, { key: "Enter" });
    await screen.findByRole("alert");
    fireEvent.change(campo, { target: { value: "B" } });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(campo).toHaveAttribute("aria-invalid", "false");

    // Erro do servidor também reseta ao trocar direto para "apagando" e voltar para "renomeando"
    fireEvent.keyDown(campo, { key: "Enter" });
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Apagar o cenário Plano A" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    fireEvent.click(screen.getByRole("button", { name: "Renomear o cenário Plano A" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("INT-CALC-R3: ações em voo marcam aria-busy/aria-disabled e vizinhoDe pula itens em voo", async () => {
    let resolverDesfixar!: (v: boolean) => void;
    let resolverApagar2!: (v: boolean) => void;
    let resolverApagar3!: (v: boolean) => void;
    invokeMock.mockImplementation((comando: string, args?: { id?: number }) => {
      if (comando === "calculadora_historico_listar") {
        return Promise.resolve([simulacao(1, 50_000, "Plano A"), simulacao(2, 60_000), simulacao(3, 70_000)]);
      }
      if (comando === "calculadora_historico_desfixar") {
        return new Promise<boolean>((resolve) => {
          resolverDesfixar = resolve;
        });
      }
      if (comando === "calculadora_historico_apagar") {
        return new Promise<boolean>((resolve) => {
          if (args?.id === 2) resolverApagar2 = resolve;
          else resolverApagar3 = resolve;
        });
      }
      return responderComando(comando);
    });
    abrir();

    const desfixarBtn = await screen.findByRole("button", { name: "Desfixar o cenário Plano A" });
    fireEvent.click(desfixarBtn);
    expect(desfixarBtn).toHaveAttribute("aria-busy", "true");
    expect(desfixarBtn).toHaveAttribute("aria-disabled", "true");
    await waitFor(() => expect(resolverDesfixar).toBeDefined());
    await act(async () => {
      resolverDesfixar(true);
    });

    const apagar2 = screen.getByRole("button", { name: /Apagar a simulação.*600,00/ });
    const apagar3 = screen.getByRole("button", { name: /Apagar a simulação.*700,00/ });
    fireEvent.click(apagar2);
    expect(apagar2).toHaveAttribute("aria-busy", "true");
    expect(apagar2).toHaveAttribute("aria-disabled", "true");

    // Enquanto item 2 ainda está em voo, apagar item 3 deve pular item 2 e mover foco para o título "Recentes"
    fireEvent.click(apagar3);
    expect(apagar3).toHaveAttribute("aria-busy", "true");
    expect(apagar3).toHaveAttribute("aria-disabled", "true");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 3, name: "Recentes" })));

    await waitFor(() => expect(resolverApagar2).toBeDefined());
    await waitFor(() => expect(resolverApagar3).toBeDefined());
    await act(async () => {
      resolverApagar2(true);
      resolverApagar3(true);
    });
  });

  it("INT-CALC-R4: CampoNome ignora Escape em IME, Enter repetido e defaultPrevented", async () => {
    backend([simulacao(1, 50_000)]);
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: /Fixar a simulação/ }));
    const campo = screen.getByRole("textbox", { name: "Nome do cenário" });

    fireEvent.keyDown(campo, { key: "Escape", isComposing: true });
    fireEvent.keyDown(campo, { key: "Escape", keyCode: 229 });
    expect(screen.getByRole("textbox", { name: "Nome do cenário" })).toBeInTheDocument();

    fireEvent.keyDown(campo, { key: "Enter", repeat: true });
    const enterPrevented = createEvent.keyDown(campo, { key: "Enter" });
    enterPrevented.preventDefault();
    fireEvent(campo, enterPrevented);
    expect(chamadas("calculadora_historico_fixar")).toHaveLength(0);
    expect(screen.getByRole("textbox", { name: "Nome do cenário" })).toBeInTheDocument();
  });

  it("INT-CALC-R5: exatamente 1 role='status' já montado antes de clicar ★ no teto de 30", async () => {
    const cheios = Array.from({ length: 30 }, (_, i) => simulacao(100 + i, 1_000 + i, `Cenário ${i}`));
    backend([...cheios, simulacao(1, 50_000)]);
    abrir();
    const estrela = await screen.findByRole("button", { name: /Fixar a simulação/ });

    expect(screen.getAllByRole("status")).toHaveLength(1);
    fireEvent.click(estrela);
    const statuses = screen.getAllByRole("status");
    expect(statuses).toHaveLength(1);
    expect(statuses[0].textContent).toContain("Limite de 30 fixados");
  });

  it("INT-CALC-R6: Salvar usa variant='outline' (sem bg-cta) e Salvar/Apagar exibem aria-busy='true' em voo", async () => {
    let resolverFixar!: () => void;
    let resolverApagar!: (v: boolean) => void;
    let resolverLimpar!: (v: number) => void;
    invokeMock.mockImplementation((comando: string) => {
      if (comando === "calculadora_historico_listar") {
        return Promise.resolve([simulacao(1, 50_000, "Plano A"), simulacao(2, 60_000)]);
      }
      if (comando === "calculadora_historico_fixar") return new Promise<void>((r) => (resolverFixar = r));
      if (comando === "calculadora_historico_apagar") return new Promise<boolean>((r) => (resolverApagar = r));
      if (comando === "calculadora_historico_limpar") return new Promise<number>((r) => (resolverLimpar = r));
      return responderComando(comando);
    });
    abrir();

    fireEvent.click(await screen.findByRole("button", { name: /Fixar a simulação/ }));
    const salvar = screen.getByRole("button", { name: "Salvar" });
    expect(salvar.className).not.toContain("bg-cta");
    expect(salvar.className).toContain("border-field-border");
    fireEvent.click(salvar);
    expect(await screen.findByRole("button", { name: "Salvando…" })).toHaveAttribute("aria-busy", "true");
    await waitFor(() => expect(resolverFixar).toBeDefined());
    await act(async () => {
      resolverFixar();
    });

    fireEvent.click(screen.getByRole("button", { name: "Apagar o cenário Plano A" }));
    const apagarFixado = within(screen.getByRole("group", { name: /Confirmar apagar/ })).getByRole("button", { name: "Apagar" });
    fireEvent.click(apagarFixado);
    expect(await within(screen.getByRole("group", { name: /Confirmar apagar/ })).findByRole("button", { name: "Apagando…" })).toHaveAttribute("aria-busy", "true");
    await waitFor(() => expect(resolverApagar).toBeDefined());
    await act(async () => {
      resolverApagar(true);
    });

    fireEvent.click(screen.getByRole("button", { name: "Limpar recentes" }));
    const apagarLimpar = within(screen.getByRole("group", { name: "Confirmar limpeza" })).getByRole("button", { name: "Apagar" });
    fireEvent.click(apagarLimpar);
    expect(await within(screen.getByRole("group", { name: "Confirmar limpeza" })).findByRole("button", { name: "Apagando…" })).toHaveAttribute("aria-busy", "true");
    await waitFor(() => expect(resolverLimpar).toBeDefined());
    await act(async () => {
      resolverLimpar(1);
    });
  });

  it("INT-CALC-R7: desfixar retornando false devolve foco ao fixado e limpar move foco para h3 Recentes antes de desmontar", async () => {
    let linhas = [simulacao(1, 50_000, "Plano A"), simulacao(2, 60_000)];
    invokeMock.mockImplementation(async (comando: string) => {
      if (comando === "calculadora_historico_listar") return linhas;
      if (comando === "calculadora_historico_desfixar") return false;
      if (comando === "calculadora_historico_limpar") {
        linhas = [simulacao(1, 50_000, "Plano A")];
        return 1;
      }
      return responderComando(comando);
    });
    abrir();

    const planoA = await screen.findByRole("button", { name: /^Plano A/ });
    // Move foco para outro lugar antes de clicar Desfixar
    fireEvent.click(screen.getByRole("button", { name: "Desfixar o cenário Plano A" }));
    await waitFor(() => expect(document.activeElement).toBe(planoA));

    fireEvent.click(screen.getByRole("button", { name: "Limpar recentes" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Confirmar limpeza" })).getByRole("button", { name: "Apagar" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 3, name: "Recentes" })));
  });

  it("INT-CALC-R8: renomear oferece Desfazer restaurando nome anterior e limpar recentes limpa pilha de desfazer", async () => {
    limparDesfazerPendente();
    backend([simulacao(1, 50_000, "Plano A"), simulacao(2, 60_000), simulacao(3, 70_000)]);
    abrir();

    fireEvent.click(await screen.findByRole("button", { name: "Renomear o cenário Plano A" }));
    const campo = screen.getByRole("textbox", { name: "Nome do cenário" });
    fireEvent.change(campo, { target: { value: "Plano B" } });
    fireEvent.keyDown(campo, { key: "Enter" });
    await waitFor(() => expect(chamadas("calculadora_historico_renomear")).toEqual([{ id: 1, nome: "Plano B" }]));

    expect(desfazerUltima()).toBe(true);
    await waitFor(() =>
      expect(chamadas("calculadora_historico_renomear")).toEqual([
        { id: 1, nome: "Plano B" },
        { id: 1, nome: "Plano A" },
      ]),
    );

    // Apaga recente 2 (coloca item na pilha de desfazer) e depois limpa recentes (deve limpar a pilha)
    fireEvent.click(screen.getByRole("button", { name: /Apagar a simulação.*600,00/ }));
    await waitFor(() => expect(chamadas("calculadora_historico_apagar")).toEqual([{ id: 2 }]));
    fireEvent.click(screen.getByRole("button", { name: "Limpar recentes" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Confirmar limpeza" })).getByRole("button", { name: "Apagar" }));
    await waitFor(() => expect(chamadas("calculadora_historico_limpar")).toHaveLength(1));
    expect(desfazerUltima()).toBe(false);
  });

  it("INT-CALC-R9: ícones de AcaoItem explicitam aria-hidden='true'", async () => {
    backend([simulacao(1, 50_000, "Plano A"), simulacao(2, 60_000)]);
    abrir();

    const botoes = [
      await screen.findByRole("button", { name: /Fixar a simulação/ }),
      screen.getByRole("button", { name: /Apagar a simulação/ }),
      screen.getByRole("button", { name: "Renomear o cenário Plano A" }),
      screen.getByRole("button", { name: "Desfixar o cenário Plano A" }),
      screen.getByRole("button", { name: "Apagar o cenário Plano A" }),
    ];
    for (const botao of botoes) {
      expect(botao.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    }
  });

  it("INT2-CALC-S1: cancelar renomear em voo e abrir apagar preserva ConfirmarApagar e foco no Cancelar", async () => {
    let resolverRenomear!: () => void;
    invokeMock.mockImplementation((comando: string) => {
      if (comando === "calculadora_historico_listar") return Promise.resolve([simulacao(1, 50_000, "Plano A")]);
      if (comando === "calculadora_historico_renomear") {
        return new Promise<void>((resolve) => {
          resolverRenomear = resolve;
        });
      }
      return responderComando(comando);
    });
    abrir();

    fireEvent.click(await screen.findByRole("button", { name: "Renomear o cenário Plano A" }));
    const campo = screen.getByRole("textbox", { name: "Nome do cenário" });
    fireEvent.change(campo, { target: { value: "Plano B" } });
    fireEvent.keyDown(campo, { key: "Enter" });
    await waitFor(() => expect(resolverRenomear).toBeDefined());

    fireEvent.keyDown(campo, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Apagar o cenário Plano A" }));

    const confirmar = screen.getByRole("group", { name: "Confirmar apagar o cenário Plano A" });
    const cancelar = within(confirmar).getByRole("button", { name: "Cancelar" });
    expect(cancelar).toHaveFocus();

    await act(async () => {
      resolverRenomear();
    });

    expect(screen.getByRole("group", { name: "Confirmar apagar o cenário Plano A" })).toBeInTheDocument();
    expect(cancelar).toHaveFocus();
  });

  it("INT2-CALC-S2: Cancelar e Escape ficam bloqueados enquanto apagar ou limpar está em voo, preservando foco e role='alert'", async () => {
    let resolverApagar!: (v: boolean) => void;
    let rejeitarLimpar!: (erro: Error) => void;
    invokeMock.mockImplementation((comando: string) => {
      if (comando === "calculadora_historico_listar") {
        return Promise.resolve([simulacao(1, 50_000, "Plano A"), simulacao(2, 60_000)]);
      }
      if (comando === "calculadora_historico_apagar") {
        return new Promise<boolean>((resolve) => {
          resolverApagar = resolve;
        });
      }
      if (comando === "calculadora_historico_limpar") {
        return new Promise<number>((_, reject) => {
          rejeitarLimpar = reject;
        });
      }
      return responderComando(comando);
    });
    abrir();

    fireEvent.click(await screen.findByRole("button", { name: "Apagar o cenário Plano A" }));
    const confirmarApagar = screen.getByRole("group", { name: "Confirmar apagar o cenário Plano A" });
    fireEvent.click(within(confirmarApagar).getByRole("button", { name: "Apagar" }));
    await waitFor(() => expect(resolverApagar).toBeDefined());

    const cancelarApagar = within(confirmarApagar).getByRole("button", { name: "Cancelar" });
    expect(cancelarApagar).toHaveAttribute("aria-disabled", "true");
    cancelarApagar.focus();
    fireEvent.click(cancelarApagar);
    fireEvent.keyDown(cancelarApagar, { key: "Escape" });
    expect(screen.getByRole("group", { name: "Confirmar apagar o cenário Plano A" })).toBeInTheDocument();
    expect(cancelarApagar).toHaveFocus();

    await act(async () => {
      resolverApagar(true);
    });

    fireEvent.click(screen.getByRole("button", { name: "Limpar recentes" }));
    const confirmarLimpar = screen.getByRole("group", { name: "Confirmar limpeza" });
    fireEvent.click(within(confirmarLimpar).getByRole("button", { name: "Apagar" }));
    await waitFor(() => expect(rejeitarLimpar).toBeDefined());

    const cancelarLimpar = within(confirmarLimpar).getByRole("button", { name: "Cancelar" });
    expect(cancelarLimpar).toHaveAttribute("aria-disabled", "true");
    cancelarLimpar.focus();
    fireEvent.click(cancelarLimpar);
    fireEvent.keyDown(cancelarLimpar, { key: "Escape" });
    expect(screen.getByRole("group", { name: "Confirmar limpeza" })).toBeInTheDocument();
    expect(cancelarLimpar).toHaveFocus();

    await act(async () => {
      rejeitarLimpar(new Error("histórico: limpar: database is locked"));
    });

    const alerta = await within(confirmarLimpar).findByRole("alert");
    expect(alerta).toHaveTextContent("Não foi possível atualizar o histórico agora. Tente de novo.");
    expect(cancelarLimpar).toHaveFocus();
  });

  it("INT2-CALC-S3: ações irmãs do mesmo item ficam desabilitadas durante mutação em voo sem marcar aria-busy nas irmãs", async () => {
    let resolverDesfixar!: (v: boolean) => void;
    let resolverRenomear!: () => void;
    let resolverApagar!: (v: boolean) => void;
    invokeMock.mockImplementation((comando: string) => {
      if (comando === "calculadora_historico_listar") {
        return Promise.resolve([simulacao(1, 50_000, "Plano A"), simulacao(2, 60_000)]);
      }
      if (comando === "calculadora_historico_desfixar") {
        return new Promise<boolean>((resolve) => {
          resolverDesfixar = resolve;
        });
      }
      if (comando === "calculadora_historico_renomear") {
        return new Promise<void>((resolve) => {
          resolverRenomear = resolve;
        });
      }
      if (comando === "calculadora_historico_apagar") {
        return new Promise<boolean>((resolve) => {
          resolverApagar = resolve;
        });
      }
      return responderComando(comando);
    });
    abrir();

    const desfixar = await screen.findByRole("button", { name: "Desfixar o cenário Plano A" });
    const lapis = screen.getByRole("button", { name: "Renomear o cenário Plano A" });
    const lixeira = screen.getByRole("button", { name: "Apagar o cenário Plano A" });

    fireEvent.click(desfixar);
    expect(desfixar).toHaveAttribute("aria-busy", "true");
    expect(lapis).toHaveAttribute("aria-disabled", "true");
    expect(lapis).not.toHaveAttribute("aria-busy", "true");
    expect(lixeira).toHaveAttribute("aria-disabled", "true");
    expect(lixeira).not.toHaveAttribute("aria-busy", "true");

    fireEvent.click(lapis);
    fireEvent.click(lixeira);
    expect(screen.queryByRole("textbox", { name: "Nome do cenário" })).toBeNull();
    expect(screen.queryByRole("group", { name: /Confirmar apagar/ })).toBeNull();

    await waitFor(() => expect(resolverDesfixar).toBeDefined());
    await act(async () => {
      resolverDesfixar(false);
    });

    fireEvent.click(lapis);
    const campo = screen.getByRole("textbox", { name: "Nome do cenário" });
    fireEvent.change(campo, { target: { value: "Plano B" } });
    fireEvent.keyDown(campo, { key: "Enter" });
    await waitFor(() => expect(resolverRenomear).toBeDefined());

    expect(desfixar).toHaveAttribute("aria-disabled", "true");
    expect(desfixar).not.toHaveAttribute("aria-busy", "true");
    expect(lixeira).toHaveAttribute("aria-disabled", "true");
    expect(lixeira).not.toHaveAttribute("aria-busy", "true");
    fireEvent.click(desfixar);
    expect(chamadas("calculadora_historico_desfixar")).toHaveLength(1);

    await act(async () => {
      resolverRenomear();
    });

    const estrela = screen.getByRole("button", { name: /Fixar a simulação/ });
    const apagarRecente = screen.getByRole("button", { name: /Apagar a simulação/ });
    fireEvent.click(apagarRecente);
    await waitFor(() => expect(resolverApagar).toBeDefined());

    expect(apagarRecente).toHaveAttribute("aria-busy", "true");
    expect(estrela).toHaveAttribute("aria-disabled", "true");
    expect(estrela).not.toHaveAttribute("aria-busy", "true");
    fireEvent.click(estrela);
    expect(screen.queryByRole("textbox", { name: "Nome do cenário" })).toBeNull();

    await act(async () => {
      resolverApagar(true);
    });
  });

  it("INT2-CALC-S4: fila serial executa dois Desfazer consecutivos de renomear em ordem e não renomeia item já apagado", async () => {
    limparDesfazerPendente();
    let chamadasRenomear = 0;
    let resolverUndo1!: () => void;
    let linhas = [simulacao(1, 50_000, "Plano A")];
    invokeMock.mockImplementation((comando: string, args?: { id?: number; nome?: string }) => {
      if (comando === "calculadora_historico_listar") return Promise.resolve([...linhas]);
      if (comando === "calculadora_historico_renomear") {
        chamadasRenomear += 1;
        linhas = linhas.map((s) => (s.id === args?.id ? { ...s, nome: args?.nome ?? null } : s));
        if (chamadasRenomear === 3) {
          return new Promise<void>((resolve) => {
            resolverUndo1 = resolve;
          });
        }
        return Promise.resolve();
      }
      if (comando === "calculadora_historico_apagar") {
        linhas = linhas.filter((s) => s.id !== args?.id);
        return Promise.resolve(true);
      }
      return responderComando(comando);
    });
    abrir();

    fireEvent.click(await screen.findByRole("button", { name: "Renomear o cenário Plano A" }));
    let campo = screen.getByRole("textbox", { name: "Nome do cenário" });
    fireEvent.change(campo, { target: { value: "Plano B" } });
    fireEvent.keyDown(campo, { key: "Enter" });
    await waitFor(() => expect(chamadas("calculadora_historico_renomear")).toEqual([{ id: 1, nome: "Plano B" }]));

    fireEvent.click(await screen.findByRole("button", { name: "Renomear o cenário Plano B" }));
    campo = screen.getByRole("textbox", { name: "Nome do cenário" });
    fireEvent.change(campo, { target: { value: "Plano C" } });
    fireEvent.keyDown(campo, { key: "Enter" });
    await waitFor(() =>
      expect(chamadas("calculadora_historico_renomear")).toEqual([
        { id: 1, nome: "Plano B" },
        { id: 1, nome: "Plano C" },
      ]),
    );

    expect(desfazerUltima()).toBe(true);
    expect(desfazerUltima()).toBe(true);
    await waitFor(() => expect(resolverUndo1).toBeDefined());
    expect(chamadas("calculadora_historico_renomear")).toHaveLength(3);

    await act(async () => {
      resolverUndo1();
    });

    await waitFor(() =>
      expect(chamadas("calculadora_historico_renomear")).toEqual([
        { id: 1, nome: "Plano B" },
        { id: 1, nome: "Plano C" },
        { id: 1, nome: "Plano B" },
        { id: 1, nome: "Plano A" },
      ]),
    );

    // Agora apaga o cenário após um rename e tenta desfazer antes de refetch de listar concluir
    let travarListar = false;
    invokeMock.mockImplementation((comando: string, args?: { id?: number; nome?: string }) => {
      if (comando === "calculadora_historico_listar") {
        return travarListar ? new Promise(() => {}) : Promise.resolve([...linhas]);
      }
      if (comando === "calculadora_historico_renomear") {
        linhas = linhas.map((s) => (s.id === args?.id ? { ...s, nome: args?.nome ?? null } : s));
        return Promise.resolve();
      }
      if (comando === "calculadora_historico_apagar") {
        linhas = linhas.filter((s) => s.id !== args?.id);
        return Promise.resolve(true);
      }
      return responderComando(comando);
    });

    fireEvent.click(await screen.findByRole("button", { name: "Renomear o cenário Plano A" }));
    campo = screen.getByRole("textbox", { name: "Nome do cenário" });
    fireEvent.change(campo, { target: { value: "Plano D" } });
    fireEvent.keyDown(campo, { key: "Enter" });
    await waitFor(() => {
      const renomeacoes = chamadas("calculadora_historico_renomear");
      expect(renomeacoes[renomeacoes.length - 1]).toEqual({ id: 1, nome: "Plano D" });
    });

    travarListar = true;
    fireEvent.click(screen.getByRole("button", { name: "Apagar o cenário Plano D" }));
    fireEvent.click(within(screen.getByRole("group", { name: /Confirmar apagar/ })).getByRole("button", { name: "Apagar" }));
    await waitFor(() => expect(chamadas("calculadora_historico_apagar")).toEqual([{ id: 1 }]));

    const totalRenomearAntes = chamadas("calculadora_historico_renomear").length;
    expect(desfazerUltima()).toBe(true);
    await waitFor(() => expect(avisarErroMock).toHaveBeenCalledWith("Esse cenário não está mais fixado."));
    expect(chamadas("calculadora_historico_renomear")).toHaveLength(totalRenomearAntes);
  });

  it("INT2-CALC-S1/S3-REV: cancelar rename em voo mantém Desfixar bloqueado e impede 2º rename até resolver", async () => {
    let resolverRenomear1!: () => void;
    let resolverRenomear2!: () => void;
    let contagem = 0;
    invokeMock.mockImplementation((comando: string) => {
      if (comando === "calculadora_historico_listar") return Promise.resolve([simulacao(1, 50_000, "Plano A")]);
      if (comando === "calculadora_historico_renomear") {
        contagem += 1;
        if (contagem === 1) {
          return new Promise<void>((resolve) => {
            resolverRenomear1 = resolve;
          });
        }
        return new Promise<void>((resolve) => {
          resolverRenomear2 = resolve;
        });
      }
      return responderComando(comando);
    });
    abrir();

    const lapis = await screen.findByRole("button", { name: "Renomear o cenário Plano A" });
    const desfixar = screen.getByRole("button", { name: "Desfixar o cenário Plano A" });

    fireEvent.click(lapis);
    let campo = screen.getByRole("textbox", { name: "Nome do cenário" });
    fireEvent.change(campo, { target: { value: "Plano B" } });
    fireEvent.keyDown(campo, { key: "Enter" });
    await waitFor(() => expect(resolverRenomear1).toBeDefined());

    // Esc cancela modo de edição antes do IPC terminar
    fireEvent.keyDown(campo, { key: "Escape" });

    // Desfixar continua bloqueado enquanto o 1º rename ainda está em voo
    expect(desfixar).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(desfixar);
    expect(chamadas("calculadora_historico_desfixar")).toHaveLength(0);

    // Reabrir Renomear e tentar salvar outro nome não dispara 2º IPC nem invalida trava
    fireEvent.click(lapis);
    campo = screen.getByRole("textbox", { name: "Nome do cenário" });
    expect(screen.getByRole("button", { name: "Salvando…" })).toHaveAttribute("aria-disabled", "true");
    fireEvent.change(campo, { target: { value: "Plano C" } });
    fireEvent.keyDown(campo, { key: "Enter" });
    expect(chamadas("calculadora_historico_renomear")).toHaveLength(1);

    await act(async () => {
      resolverRenomear1();
    });

    // Campo permanece aberto porque o token do 1º rename foi invalidado ao cancelar; agora permite enviar Plano C
    expect(desfixar).not.toHaveAttribute("aria-disabled", "true");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Nome do cenário" }), { key: "Enter" });
    await waitFor(() => expect(resolverRenomear2).toBeDefined());
    expect(chamadas("calculadora_historico_renomear")).toEqual([
      { id: 1, nome: "Plano B" },
      { id: 1, nome: "Plano C" },
    ]);

    await act(async () => {
      resolverRenomear2();
    });
  });

  it("INT2-CALC-S4-REV: fila serial em módulo mantém ordem de 2x Ctrl+Z mesmo após fechar e reabrir Recentes", async () => {
    limparDesfazerPendente();
    let chamadasRenomear = 0;
    let resolverUndo1!: () => void;
    let linhas = [simulacao(1, 50_000, "Plano A")];
    invokeMock.mockImplementation((comando: string, args?: { id?: number; nome?: string }) => {
      if (comando === "calculadora_historico_listar") return Promise.resolve([...linhas]);
      if (comando === "calculadora_historico_renomear") {
        chamadasRenomear += 1;
        linhas = linhas.map((s) => (s.id === args?.id ? { ...s, nome: args?.nome ?? null } : s));
        if (chamadasRenomear === 3) {
          return new Promise<void>((resolve) => {
            resolverUndo1 = resolve;
          });
        }
        return Promise.resolve();
      }
      return responderComando(comando);
    });
    abrir();

    fireEvent.click(await screen.findByRole("button", { name: "Renomear o cenário Plano A" }));
    let campo = screen.getByRole("textbox", { name: "Nome do cenário" });
    fireEvent.change(campo, { target: { value: "Plano B" } });
    fireEvent.keyDown(campo, { key: "Enter" });
    await waitFor(() => expect(chamadas("calculadora_historico_renomear")).toEqual([{ id: 1, nome: "Plano B" }]));

    // Fecha e reabre Recentes (desmonta e remonta ItemFixado/useRenomearSimulacao)
    fireEvent.click(screen.getByRole("button", { name: "Fechar" }));
    fireEvent.click(screen.getByRole("button", { name: "Recentes" }));

    fireEvent.click(await screen.findByRole("button", { name: "Renomear o cenário Plano B" }));
    campo = screen.getByRole("textbox", { name: "Nome do cenário" });
    fireEvent.change(campo, { target: { value: "Plano C" } });
    fireEvent.keyDown(campo, { key: "Enter" });
    await waitFor(() =>
      expect(chamadas("calculadora_historico_renomear")).toEqual([
        { id: 1, nome: "Plano B" },
        { id: 1, nome: "Plano C" },
      ]),
    );

    expect(desfazerUltima()).toBe(true);
    expect(desfazerUltima()).toBe(true);
    await waitFor(() => expect(resolverUndo1).toBeDefined());
    expect(chamadas("calculadora_historico_renomear")).toHaveLength(3);

    await act(async () => {
      resolverUndo1();
    });

    await waitFor(() =>
      expect(chamadas("calculadora_historico_renomear")).toEqual([
        { id: 1, nome: "Plano B" },
        { id: 1, nome: "Plano C" },
        { id: 1, nome: "Plano B" },
        { id: 1, nome: "Plano A" },
      ]),
    );
  });
});
