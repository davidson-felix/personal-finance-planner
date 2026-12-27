import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as alocacao from "@/lib/alocacao";
import type { ClasseCarteira } from "@/lib/alocacao";
import { desfazerUltima, limparDesfazerPendente } from "@/lib/desfazerProtecao";
import { invokeCommand } from "@/lib/tauri";
import type { ClasseAlocacaoDetalhe } from "@/types/domain";

vi.mock("@/lib/tauri", () => ({ invokeCommand: vi.fn() }));

import { BarraAlocacao } from "./BarraAlocacao";

afterEach(() => {
  limparDesfazerPendente();
  vi.mocked(invokeCommand).mockReset();
});

const classe = (nome: string, atualBp: number): ClasseAlocacaoDetalhe => ({
  classe: nome,
  valorAtualCentavosBrl: atualBp > 0 ? 100_00 : 0,
  atualBp,
  alvoBp: 2_500,
  desvioBp: atualBp - 2_500,
});

function renderizar(
  classes: ClasseAlocacaoDetalhe[] | undefined,
  carregandoAlocacao: boolean,
  erroAlocacao?: boolean,
  classeSelecionada: ClasseCarteira | null = null,
  onSelecionarClasse: (classe: ClasseCarteira | null) => void = vi.fn(),
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <BarraAlocacao
        classes={classes}
        carregandoAlocacao={carregandoAlocacao}
        erroAlocacao={erroAlocacao}
        classeSelecionada={classeSelecionada}
        onSelecionarClasse={onSelecionarClasse}
      />
    </QueryClientProvider>,
  );
  return screen.getByRole("img", {
    hidden: true,
    name: (name, el) =>
      name.startsWith("Proporção da carteira por classe") ||
      (el.getAttribute("aria-label")?.startsWith("Proporção da carteira por classe") ?? false),
  });
}

const TEXTO_SEM_COTACAO = "Sem cotação para calcular a alocação.";

describe("BarraAlocacao — barra sem alocação (B-CAR-6)", () => {
  // Regressão (14/11/2026): sem cotação a barra pulsava para sempre, como se ainda carregasse.
  it("sem alocação e fora de carregamento, a barra fica parada e o texto explica", () => {
    const barra = renderizar([classe("Renda Fixa", 0), classe("Ações BR", 0)], false);

    expect(barra.querySelector('[class*="animate-pulse"]')).toBeNull();
    expect(screen.getByText(TEXTO_SEM_COTACAO)).toBeInTheDocument();
  });

  it("carregando, o pulso só anima para quem não pediu menos movimento e o texto não aparece", () => {
    const barra = renderizar(undefined, true);

    const pulso = barra.querySelector('[class*="animate-pulse"]');
    expect(pulso).not.toBeNull();
    expect(pulso?.classList.contains("motion-safe:animate-pulse")).toBe(true);
    expect(pulso?.classList.contains("animate-pulse")).toBe(false);
    expect(screen.queryByText(TEXTO_SEM_COTACAO)).not.toBeInTheDocument();
  });

  it("com alocação, mostra os trechos e nenhum aviso", () => {
    const barra = renderizar([classe("Renda Fixa", 6_000), classe("Ações BR", 4_000)], false);

    expect(barra.querySelector('[class*="animate-pulse"]')).toBeNull();
    expect(screen.queryByText(TEXTO_SEM_COTACAO)).not.toBeInTheDocument();
  });

  it("sem cotação e sem erro: a imagem não aparece em queryByRole e o div tem aria-hidden='true'", () => {
    renderizar([classe("Renda Fixa", 0), classe("Ações BR", 0)], false, false);

    expect(screen.queryByRole("img", { name: (name) => name.startsWith("Proporção da carteira por classe") })).toBeNull();
    const imagem = screen.queryByRole("img", {
      hidden: true,
      name: (name, el) =>
        name.startsWith("Proporção da carteira por classe") ||
        (el.getAttribute("aria-label")?.startsWith("Proporção da carteira por classe") ?? false),
    });
    expect(imagem).not.toBeNull();
    expect(imagem).toHaveAttribute("aria-hidden", "true");
  });

  it("com erro de alocação fora de carregamento: a imagem não aparece em queryByRole e o div tem aria-hidden='true'", () => {
    renderizar(undefined, false, true);

    expect(screen.queryByRole("img", { name: (name) => name.startsWith("Proporção da carteira por classe") })).toBeNull();
    const imagem = screen.queryByRole("img", {
      hidden: true,
      name: (name, el) =>
        name.startsWith("Proporção da carteira por classe") ||
        (el.getAttribute("aria-label")?.startsWith("Proporção da carteira por classe") ?? false),
    });
    expect(imagem).not.toBeNull();
    expect(imagem).toHaveAttribute("aria-hidden", "true");
  });

  it("com segmentos (cotação presente): getByRole acha a imagem e ela não tem aria-hidden", () => {
    renderizar([classe("Renda Fixa", 6_000), classe("Ações BR", 4_000)], false, false);

    const imagem = screen.getByRole("img", { name: (name) => name.startsWith("Proporção da carteira por classe") });
    expect(imagem).toBeInTheDocument();
    expect(imagem).not.toHaveAttribute("aria-hidden");
  });
});

describe("BarraAlocacao — interatividade e acessibilidade (I-CAR-2/I-CAR-10)", () => {
  // decisão I-CAR-2/I-CAR-10 de 14/11/2026: a barra deixa de ser region e vira img com nome contendo classes e percentuais
  it("com segmentos, getByRole acha a barra como img com classes e percentuais no nome, e role region deixa de existir", () => {
    renderizar([classe("Renda Fixa", 3_800), classe("Ações BR", 2_700)], false, false);

    const img = screen.getByRole("img", { name: "Proporção da carteira por classe: Renda Fixa 38%, Ações BR 27%" });
    expect(img).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Proporção da carteira por classe" })).toBeNull();
  });

  // decisão I-CAR-2/I-CAR-10 de 14/11/2026: barra fora da ordem de tabulação, sem elementos focáveis nem role button nos segmentos
  it("dentro da barra nenhum elemento é focável e nenhum segmento tem role button", () => {
    const barra = renderizar([classe("Renda Fixa", 6_000), classe("Ações BR", 4_000)], false, false);

    const focaveis = barra.querySelectorAll("button, [tabindex], a, input");
    expect(focaveis.length).toBe(0);

    const segmentos = barra.querySelectorAll("[data-c]");
    expect(segmentos.length).toBeGreaterThan(0);
    segmentos.forEach((seg) => {
      expect(seg.getAttribute("role")).toBeNull();
    });
  });

  // decisão de produto de 14/11/2026: o clique na barra fica
  it("clicar num segmento da barra chama onSelecionarClasse com a classe e clicar no já selecionado chama com null", async () => {
    const user = userEvent.setup();
    const onSelecionar = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container, rerender } = render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={[classe("Renda Fixa", 6_000), classe("Ações BR", 4_000)]}
          carregandoAlocacao={false}
          classeSelecionada={null}
          onSelecionarClasse={onSelecionar}
        />
      </QueryClientProvider>,
    );

    const segmentoRF = container.querySelector('[data-c="Renda Fixa"]');
    expect(segmentoRF).not.toBeNull();
    await user.click(segmentoRF!);
    expect(onSelecionar).toHaveBeenCalledWith("Renda Fixa");

    rerender(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={[classe("Renda Fixa", 6_000), classe("Ações BR", 4_000)]}
          carregandoAlocacao={false}
          classeSelecionada="Renda Fixa"
          onSelecionarClasse={onSelecionar}
        />
      </QueryClientProvider>,
    );

    const segmentoRFSelecionado = container.querySelector('[data-c="Renda Fixa"]');
    await user.click(segmentoRFSelecionado!);
    expect(onSelecionar).toHaveBeenCalledWith(null);
  });

  // decisão I-CAR-2/I-CAR-10 de 14/11/2026: legenda filtra com Enter e Espaço via Tab, e botões da legenda não têm role redundante
  it("legenda: dar Tab até o botão da classe, Enter e Espaço chamam onSelecionarClasse, e botões não têm role redundante", async () => {
    const user = userEvent.setup();
    const onSelecionar = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={[classe("Renda Fixa", 6_000), classe("Ações BR", 4_000)]}
          carregandoAlocacao={false}
          classeSelecionada={null}
          onSelecionarClasse={onSelecionar}
        />
      </QueryClientProvider>,
    );

    const botaoRF = screen.getByRole("button", { name: /Renda Fixa/ });
    expect(botaoRF.getAttribute("role")).toBeNull();

    await user.tab();
    expect(screen.getByRole("button", { name: "Todos os ativos" })).toHaveFocus();
    await user.tab();
    expect(botaoRF).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(onSelecionar).toHaveBeenCalledWith("Renda Fixa");

    onSelecionar.mockClear();
    await user.keyboard(" ");
    expect(onSelecionar).toHaveBeenCalledWith("Renda Fixa");

    const todosBotoes = screen.getAllByRole("button");
    todosBotoes.forEach((btn) => {
      expect(btn.getAttribute("role")).toBeNull();
    });
  });

  // decisão I-CAR-2/I-CAR-10 de 14/11/2026: botão Ver todas existe quando filtrado, sem aria-pressed, e clicar chama onSelecionarClasse(null)
  it("com classeSelecionada definida, o botão Ver todas existe, não tem aria-pressed e clicar chama onSelecionarClasse(null)", async () => {
    const user = userEvent.setup();
    const onSelecionar = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={[classe("Renda Fixa", 6_000), classe("Ações BR", 4_000)]}
          carregandoAlocacao={false}
          classeSelecionada="Renda Fixa"
          onSelecionarClasse={onSelecionar}
        />
      </QueryClientProvider>,
    );

    const botaoVerTodas = screen.getByRole("button", { name: "Ver todas" });
    expect(botaoVerTodas).toBeInTheDocument();
    expect(botaoVerTodas).not.toHaveAttribute("aria-pressed");
    expect(botaoVerTodas.getAttribute("role")).toBeNull();

    await user.click(botaoVerTodas);
    expect(onSelecionar).toHaveBeenCalledWith(null);
  });

  it("INT-CAR-P6 · acionar 'Ver todas' pelo teclado move o foco para 'Todos os ativos'", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={[classe("Renda Fixa", 6_000), classe("Ações BR", 4_000)]}
          carregandoAlocacao={false}
          classeSelecionada="Renda Fixa"
          onSelecionarClasse={(classeNova) => {
            rerender(
              <QueryClientProvider client={queryClient}>
                <BarraAlocacao
                  classes={[classe("Renda Fixa", 6_000), classe("Ações BR", 4_000)]}
                  carregandoAlocacao={false}
                  classeSelecionada={classeNova}
                  onSelecionarClasse={vi.fn()}
                />
              </QueryClientProvider>,
            );
          }}
        />
      </QueryClientProvider>,
    );

    const botaoVerTodas = screen.getByRole("button", { name: "Ver todas" });
    botaoVerTodas.focus();
    await user.keyboard("{Enter}");

    expect(screen.queryByRole("button", { name: "Ver todas" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Todos os ativos" })).toHaveFocus();
  });
});

describe("BarraAlocacao — linha de estado da meta e régua (V-CAR-8 e V-CAR-9)", () => {
  // decisão V-CAR-8/V-CAR-9 de 14/11/2026: texto Fora da meta: FIIs 4 pontos abaixo para um caso com FIIs 4 pontos abaixo da meta
  it("decisão V-CAR-8/V-CAR-9 de 14/11/2026: texto Fora da meta: FIIs 4 pontos abaixo para um caso com FIIs 4 pontos abaixo da meta", () => {
    // monte classes com alvoBp e desvioBp coerentes
    const classesMaquete: ClasseAlocacaoDetalhe[] = [
      { classe: "Renda Fixa", valorAtualCentavosBrl: 3800, atualBp: 3800, alvoBp: 4000, desvioBp: -200 },
      { classe: "Ações BR", valorAtualCentavosBrl: 2700, atualBp: 2700, alvoBp: 2500, desvioBp: 200 },
      { classe: "FIIs", valorAtualCentavosBrl: 1100, atualBp: 1100, alvoBp: 1500, desvioBp: -400 },
      { classe: "Internacional", valorAtualCentavosBrl: 1900, atualBp: 1900, alvoBp: 1500, desvioBp: 400 },
      { classe: "Cripto", valorAtualCentavosBrl: 500, atualBp: 500, alvoBp: 500, desvioBp: 0 },
    ];
    vi.spyOn(alocacao, "respostaMeta").mockReturnValueOnce({
      nivel: "quase",
      classe: "FIIs",
      desvioBp: -400,
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={classesMaquete}
          carregandoAlocacao={false}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
        />
      </QueryClientProvider>,
    );
    const estado = screen.getByText("Fora da meta: FIIs 4 pontos abaixo");
    expect(estado).toBeInTheDocument();
    expect(estado).toHaveClass("text-warning");
  });

  // decisão V-CAR-8/V-CAR-9 de 14/11/2026: Na meta quando todas dentro do limite
  it("decisão V-CAR-8/V-CAR-9 de 14/11/2026: Na meta quando todas dentro do limite", () => {
    const classesNaMeta: ClasseAlocacaoDetalhe[] = [
      { classe: "Renda Fixa", valorAtualCentavosBrl: 5000, atualBp: 5000, alvoBp: 5000, desvioBp: 0 },
      { classe: "Ações BR", valorAtualCentavosBrl: 5000, atualBp: 5000, alvoBp: 5000, desvioBp: 0 },
    ];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={classesNaMeta}
          carregandoAlocacao={false}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
        />
      </QueryClientProvider>,
    );
    const estado = screen.getByText("Na meta");
    expect(estado).toBeInTheDocument();
    expect(estado).toHaveClass("text-positive");
  });

  // decisão V-CAR-8/V-CAR-9 de 14/11/2026: Sem meta definida quando todas alvoBp 0
  it("decisão V-CAR-8/V-CAR-9 de 14/11/2026: Sem meta definida", async () => {
    const user = userEvent.setup();
    const onAbrirEditarMetas = vi.fn();
    const classesSemMeta: ClasseAlocacaoDetalhe[] = [
      { classe: "Renda Fixa", valorAtualCentavosBrl: 5000, atualBp: 5000, alvoBp: 0, desvioBp: 5000 },
      { classe: "Ações BR", valorAtualCentavosBrl: 5000, atualBp: 5000, alvoBp: 0, desvioBp: 5000 },
    ];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={classesSemMeta}
          onAbrirEditarMetas={onAbrirEditarMetas}
          carregandoAlocacao={false}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
        />
      </QueryClientProvider>,
    );
    const estado = screen.getByText("Sem meta definida");
    expect(estado).toBeInTheDocument();
    expect(estado).toHaveClass("text-fg-muted");
    const botao = screen.getByRole("button", { name: "Editar metas" });
    expect(botao).toBeInTheDocument();
    await user.click(botao);
    expect(onAbrirEditarMetas).toHaveBeenCalledTimes(1);
  });

  // decisão V-CAR-8/V-CAR-9 de 14/11/2026: a quantidade de marcas da régua igual a da maquete para o caso montado
  it("com editandoMetas true o botão Editar metas não aparece", () => {
    const classesSemMeta: ClasseAlocacaoDetalhe[] = [
      { classe: "Renda Fixa", valorAtualCentavosBrl: 5000, atualBp: 5000, alvoBp: 0, desvioBp: 5000 },
      { classe: "Ações BR", valorAtualCentavosBrl: 5000, atualBp: 5000, alvoBp: 0, desvioBp: 5000 },
    ];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={classesSemMeta}
          carregandoAlocacao={false}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
          onAbrirEditarMetas={vi.fn()}
          editandoMetas={true}
        />
      </QueryClientProvider>,
    );
    expect(screen.queryByRole("button", { name: "Editar metas" })).not.toBeInTheDocument();
  });

  it("sem a prop onAbrirEditarMetas o botão Editar metas não aparece", () => {
    const classesSemMeta: ClasseAlocacaoDetalhe[] = [
      { classe: "Renda Fixa", valorAtualCentavosBrl: 5000, atualBp: 5000, alvoBp: 0, desvioBp: 5000 },
      { classe: "Ações BR", valorAtualCentavosBrl: 5000, atualBp: 5000, alvoBp: 0, desvioBp: 5000 },
    ];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={classesSemMeta}
          carregandoAlocacao={false}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(screen.queryByRole("button", { name: "Editar metas" })).not.toBeInTheDocument();
  });

  it("em estado Fora da meta o botão Editar metas aparece", () => {
    vi.spyOn(alocacao, "respostaMeta").mockReturnValueOnce({
      nivel: "quase",
      classe: "FIIs",
      desvioBp: -400,
    });
    const classesMaquete: ClasseAlocacaoDetalhe[] = [
      { classe: "Renda Fixa", valorAtualCentavosBrl: 3800, atualBp: 3800, alvoBp: 4000, desvioBp: -200 },
      { classe: "Ações BR", valorAtualCentavosBrl: 2700, atualBp: 2700, alvoBp: 2500, desvioBp: 200 },
      { classe: "FIIs", valorAtualCentavosBrl: 1100, atualBp: 1100, alvoBp: 1500, desvioBp: -400 },
      { classe: "Internacional", valorAtualCentavosBrl: 1900, atualBp: 1900, alvoBp: 1500, desvioBp: 400 },
      { classe: "Cripto", valorAtualCentavosBrl: 500, atualBp: 500, alvoBp: 500, desvioBp: 0 },
    ];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={classesMaquete}
          carregandoAlocacao={false}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
          onAbrirEditarMetas={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("button", { name: "Editar metas" })).toBeInTheDocument();
  });

  it("em estado Na meta o botão Editar metas não aparece", () => {
    const classesNaMeta: ClasseAlocacaoDetalhe[] = [
      { classe: "Renda Fixa", valorAtualCentavosBrl: 5000, atualBp: 5000, alvoBp: 5000, desvioBp: 0 },
      { classe: "Ações BR", valorAtualCentavosBrl: 5000, atualBp: 5000, alvoBp: 5000, desvioBp: 0 },
    ];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={classesNaMeta}
          carregandoAlocacao={false}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
          onAbrirEditarMetas={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(screen.queryByRole("button", { name: "Editar metas" })).not.toBeInTheDocument();
  });

  it("decisão V-CAR-8/V-CAR-9 de 14/11/2026: a quantidade de marcas da regua igual a da maquete para o caso montado", () => {
    const classesMaquete: ClasseAlocacaoDetalhe[] = [
      { classe: "Renda Fixa", valorAtualCentavosBrl: 3800, atualBp: 3800, alvoBp: 4000, desvioBp: -200 },
      { classe: "Ações BR", valorAtualCentavosBrl: 2700, atualBp: 2700, alvoBp: 2500, desvioBp: 200 },
      { classe: "FIIs", valorAtualCentavosBrl: 1100, atualBp: 1100, alvoBp: 1500, desvioBp: -400 },
      { classe: "Internacional", valorAtualCentavosBrl: 1900, atualBp: 1900, alvoBp: 1500, desvioBp: 400 },
      { classe: "Cripto", valorAtualCentavosBrl: 500, atualBp: 500, alvoBp: 500, desvioBp: 0 },
    ];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={classesMaquete}
          carregandoAlocacao={false}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
        />
      </QueryClientProvider>,
    );
    const regua = container.querySelector('[aria-hidden="true"].h-2');
    expect(regua).not.toBeNull();
    const marcas = regua!.querySelectorAll(".w-px");
    expect(marcas).toHaveLength(4);
    expect((marcas[0] as HTMLElement).style.left).toBe("40%");
    expect((marcas[1] as HTMLElement).style.left).toBe("65%");
    expect((marcas[2] as HTMLElement).style.left).toBe("80%");
    expect((marcas[3] as HTMLElement).style.left).toBe("95%");
  });

  // Decisão de produto de 15/11/2026 (revertendo a decisão de 14/11 sobre o erro silencioso):
  // (a) com erroAlocacao verdadeiro e onTentarDeNovo passado, o texto «Não foi possível calcular a alocação. Atualize as cotações e tente de novo.»
  // aparece, o botão «Tentar de novo» aparece e clicar nele chama o onTentarDeNovo uma vez, e NÃO existe role alert
  it("decisão de 15/11/2026: com erroAlocacao e onTentarDeNovo, exibe mensagem e botão Tentar de novo sem role alert", async () => {
    const user = userEvent.setup();
    const onTentarDeNovo = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={undefined}
          carregandoAlocacao={false}
          erroAlocacao={true}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
          onTentarDeNovo={onTentarDeNovo}
        />
      </QueryClientProvider>,
    );
    expect(
      screen.getByText("Não foi possível calcular a alocação. Atualize as cotações e tente de novo."),
    ).toBeInTheDocument();
    const botao = screen.getByRole("button", { name: "Tentar de novo" });
    expect(botao).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await user.click(botao);
    expect(onTentarDeNovo).toHaveBeenCalledTimes(1);
  });

  // Decisão de produto de 15/11/2026 (revertendo a decisão de 14/11 sobre o erro silencioso):
  // (b) com erroAlocacao verdadeiro e sem onTentarDeNovo, o texto aparece e o botão não
  it("decisão de 15/11/2026: com erroAlocacao e sem onTentarDeNovo, exibe mensagem e botão não aparece", () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={undefined}
          carregandoAlocacao={false}
          erroAlocacao={true}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(
      screen.getByText("Não foi possível calcular a alocação. Atualize as cotações e tente de novo."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  // decisão V-CAR-8/V-CAR-9 de 14/11/2026: carregandoAlocacao mostra traço visual e span sr-only Carregando…
  it("decisão V-CAR-8/V-CAR-9 de 14/11/2026: carregandoAlocacao mostra traco visual e span sr-only Carregando…", () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={undefined}
          carregandoAlocacao={true}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText("—")).toBeInTheDocument();
    expect(screen.getByText("Carregando…")).toHaveClass("sr-only");
  });

  // decisão V-CAR-8/V-CAR-9 de 14/11/2026: texto Fora da meta no singular e direção acima com text-negative quando nível não
  it("decisão V-CAR-8/V-CAR-9 de 14/11/2026: texto Fora da meta usa ponto no singular e text-negative quando nível não", () => {
    const classes = [classe("Renda Fixa", 6_000)];
    vi.spyOn(alocacao, "respostaMeta").mockReturnValueOnce({
      nivel: "nao",
      classe: "Renda Fixa",
      desvioBp: 100,
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={classes}
          carregandoAlocacao={false}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
        />
      </QueryClientProvider>,
    );
    const estado = screen.getByText("Fora da meta: Renda Fixa 1 ponto acima");
    expect(estado).toBeInTheDocument();
    expect(estado).toHaveClass("text-negative");
  });

  // decisão V-CAR-9 de 14/11/2026: opacidade do filtro na barra mantém no mínimo 60
  it("decisão V-CAR-9 de 14/11/2026: com filtro ativo os outros segmentos da barra tem opacity-60", () => {
    const classes = [
      classe("Renda Fixa", 6_000),
      classe("Ações BR", 4_000),
    ];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={classes}
          carregandoAlocacao={false}
          classeSelecionada="Renda Fixa"
          onSelecionarClasse={vi.fn()}
        />
      </QueryClientProvider>,
    );
    const segmentoAcoes = container.querySelector('[data-c="Ações BR"]');
    expect(segmentoAcoes?.className).toContain("opacity-60");
    expect(segmentoAcoes?.className).not.toContain("opacity-30");
  });

  it("com filtro ativo, o botão da legenda não selecionado não tem a classe opacity-60 e o elemento da bolinha tem", () => {
    const classes = [
      classe("Renda Fixa", 6_000),
      classe("Ações BR", 4_000),
    ];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={classes}
          carregandoAlocacao={false}
          classeSelecionada="Renda Fixa"
          onSelecionarClasse={vi.fn()}
        />
      </QueryClientProvider>,
    );
    const botaoAcoes = screen.getByRole("button", { name: /Ações BR/ });
    expect(botaoAcoes.className).not.toContain("opacity-60");
    const bolinha = botaoAcoes.querySelector('[aria-hidden="true"]');
    expect(bolinha).not.toBeNull();
    expect(bolinha?.className).toContain("opacity-60");
  });

  it("quando a soma atual da barra é zero (sem cotação), a linha mostra traço e não contém Fora da meta", () => {
    const classesComMetasSemCotacao: ClasseAlocacaoDetalhe[] = [
      { classe: "Renda Fixa", valorAtualCentavosBrl: 0, atualBp: 0, alvoBp: 5_000, desvioBp: -5_000 },
      { classe: "Ações BR", valorAtualCentavosBrl: 0, atualBp: 0, alvoBp: 5_000, desvioBp: -5_000 },
    ];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={classesComMetasSemCotacao}
          carregandoAlocacao={false}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText("—")).toBeInTheDocument();
    expect(screen.queryByText(/Fora da meta/)).not.toBeInTheDocument();
  });

  it("com alvoBp maior que zero mas valorAtualCentavosBrl e atualBp zerados em todas, nenhum elemento data-marca-meta existe", () => {
    const classesComMetasSemCotacao: ClasseAlocacaoDetalhe[] = [
      { classe: "Renda Fixa", valorAtualCentavosBrl: 0, atualBp: 0, alvoBp: 5_000, desvioBp: -5_000 },
      { classe: "Ações BR", valorAtualCentavosBrl: 0, atualBp: 0, alvoBp: 5_000, desvioBp: -5_000 },
    ];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={classesComMetasSemCotacao}
          carregandoAlocacao={false}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(container.querySelector("[data-marca-meta]")).toBeNull();
  });

  it("desvio de 510 bp mostra 6 pontos (Math.ceil) e 400 bp continua mostrando 4", () => {
    const classes = [classe("Renda Fixa", 6_000), classe("Ações BR", 4_000)];
    vi.spyOn(alocacao, "respostaMeta").mockReturnValueOnce({
      nivel: "quase",
      classe: "Renda Fixa",
      desvioBp: 510,
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={classes}
          carregandoAlocacao={false}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText("Fora da meta: Renda Fixa 6 pontos acima")).toBeInTheDocument();

    vi.spyOn(alocacao, "respostaMeta").mockReturnValueOnce({
      nivel: "quase",
      classe: "Renda Fixa",
      desvioBp: -400,
    });
    rerender(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={classes}
          carregandoAlocacao={false}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText("Fora da meta: Renda Fixa 4 pontos abaixo")).toBeInTheDocument();
  });
});

describe("BarraAlocacao — erro residual e ref de capacidade no Desfazer (B2-CAR-9)", () => {
  it("limpa erro residual de salvarMetas ao fechar e reabrir Editar metas", async () => {
    const user = userEvent.setup();
    vi.mocked(invokeCommand).mockResolvedValueOnce({
      ok: false,
      erro: "informe uma meta para cada classe",
      sugestao: { classes: [], classePrioritaria: null, valorSugeridoCentavos: null },
    });
    const classes: ClasseAlocacaoDetalhe[] = [
      { classe: "Renda Fixa", valorAtualCentavosBrl: 5000, atualBp: 5000, alvoBp: 5000, desvioBp: 0 },
      { classe: "Ações BR", valorAtualCentavosBrl: 5000, atualBp: 5000, alvoBp: 5000, desvioBp: 0 },
    ];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={classes}
          carregandoAlocacao={false}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
          editandoMetas={true}
          onFecharEditarMetas={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Salvar metas" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();

    rerender(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={classes}
          carregandoAlocacao={false}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
          editandoMetas={false}
          onFecharEditarMetas={vi.fn()}
        />
      </QueryClientProvider>,
    );
    rerender(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={classes}
          carregandoAlocacao={false}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
          editandoMetas={true}
          onFecharEditarMetas={vi.fn()}
        />
      </QueryClientProvider>,
    );

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("Desfazer lê a capacidadeAporteCentavos atual via ref em vez da closure antiga", async () => {
    const user = userEvent.setup();
    vi.mocked(invokeCommand).mockResolvedValue({
      ok: true,
      erro: null,
      sugestao: { classes: [], classePrioritaria: null, valorSugeridoCentavos: null },
    });
    const classes: ClasseAlocacaoDetalhe[] = [
      { classe: "Renda Fixa", valorAtualCentavosBrl: 5000, atualBp: 5000, alvoBp: 5000, desvioBp: 0 },
      { classe: "Ações BR", valorAtualCentavosBrl: 5000, atualBp: 5000, alvoBp: 5000, desvioBp: 0 },
    ];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={classes}
          carregandoAlocacao={false}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
          editandoMetas={true}
          onFecharEditarMetas={vi.fn()}
          capacidadeAporteCentavos={100_000}
        />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Salvar metas" }));
    await waitFor(() =>
      expect(invokeCommand).toHaveBeenCalledWith(
        "portfolio_metas_salvar",
        expect.objectContaining({ capacidadeAporteCentavos: 100_000 }),
      ),
    );

    vi.mocked(invokeCommand).mockClear();
    rerender(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={classes}
          carregandoAlocacao={false}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
          editandoMetas={false}
          onFecharEditarMetas={vi.fn()}
          capacidadeAporteCentavos={250_000}
        />
      </QueryClientProvider>,
    );

    await act(async () => {
      desfazerUltima();
    });

    await waitFor(() =>
      expect(invokeCommand).toHaveBeenCalledWith(
        "portfolio_metas_salvar",
        expect.objectContaining({ capacidadeAporteCentavos: 250_000 }),
      ),
    );
  });

  it("INT-CAR-P2 · não escreve capacidadeAporteRef durante o render e mantém restauração sob StrictMode", async () => {
    const { readFileSync } = (await import("node:fs" as string)) as {
      readFileSync(caminho: string, codificacao: "utf8"): string;
    };
    const fonte = readFileSync("src/routes/Carteira/BarraAlocacao.tsx", "utf8");
    expect(fonte).not.toMatch(/useRef\(capacidadeAporteCentavos\);\s*\r?\n\s*capacidadeAporteRef\.current\s*=/);

    const user = userEvent.setup();
    vi.mocked(invokeCommand).mockResolvedValue({
      ok: true,
      erro: null,
      sugestao: { classes: [], classePrioritaria: null, valorSugeridoCentavos: null },
    });
    const classes: ClasseAlocacaoDetalhe[] = [
      { classe: "Renda Fixa", valorAtualCentavosBrl: 5000, atualBp: 5000, alvoBp: 5000, desvioBp: 0 },
      { classe: "Ações BR", valorAtualCentavosBrl: 5000, atualBp: 5000, alvoBp: 5000, desvioBp: 0 },
    ];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const { rerender } = render(
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <BarraAlocacao
            classes={classes}
            carregandoAlocacao={false}
            classeSelecionada={null}
            onSelecionarClasse={vi.fn()}
            editandoMetas={true}
            onFecharEditarMetas={vi.fn()}
            capacidadeAporteCentavos={100_000}
          />
        </QueryClientProvider>
      </StrictMode>,
    );

    await user.click(screen.getByRole("button", { name: "Salvar metas" }));
    await waitFor(() => expect(invokeCommand).toHaveBeenCalledTimes(1));

    vi.mocked(invokeCommand).mockClear();
    rerender(
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <BarraAlocacao
            classes={classes}
            carregandoAlocacao={false}
            classeSelecionada={null}
            onSelecionarClasse={vi.fn()}
            editandoMetas={false}
            onFecharEditarMetas={vi.fn()}
            capacidadeAporteCentavos={320_000}
          />
        </QueryClientProvider>
      </StrictMode>,
    );

    await act(async () => {
      desfazerUltima();
    });

    await waitFor(() =>
      expect(invokeCommand).toHaveBeenCalledWith(
        "portfolio_metas_salvar",
        expect.objectContaining({ capacidadeAporteCentavos: 320_000 }),
      ),
    );
  });

  it("INT-CAR-P3 · digitar num campo de meta após erro do servidor limpa o alerta e o aria-describedby", async () => {
    const user = userEvent.setup();
    vi.mocked(invokeCommand).mockResolvedValueOnce({
      ok: false,
      erro: "informe uma meta para cada classe",
      sugestao: { classes: [], classePrioritaria: null, valorSugeridoCentavos: null },
    });
    const classes: ClasseAlocacaoDetalhe[] = [
      { classe: "Renda Fixa", valorAtualCentavosBrl: 5000, atualBp: 5000, alvoBp: 5000, desvioBp: 0 },
      { classe: "Ações BR", valorAtualCentavosBrl: 5000, atualBp: 5000, alvoBp: 5000, desvioBp: 0 },
    ];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={classes}
          carregandoAlocacao={false}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
          editandoMetas={true}
          onFecharEditarMetas={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Salvar metas" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();

    const campoRF = screen.getByLabelText("Meta de Renda Fixa (%)");
    expect(campoRF.getAttribute("aria-describedby")).toContain("editar-metas-erro");

    await user.clear(campoRF);
    await user.type(campoRF, "60");

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(campoRF.getAttribute("aria-describedby") ?? "").not.toContain("editar-metas-erro");
  });

  it("INT-CAR-P10 · 'Tentar de novo' em BarraAlocacao sinaliza refetch em voo sem role='alert'", async () => {
    const user = userEvent.setup();
    const onTentarDeNovo = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={undefined}
          carregandoAlocacao={false}
          erroAlocacao={true}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
          onTentarDeNovo={onTentarDeNovo}
          tentandoDeNovo={true}
        />
      </QueryClientProvider>,
    );

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    const btnTentando = screen.getByRole("button", { name: "Tentando…" });
    expect(btnTentando).toHaveAttribute("aria-busy", "true");
    expect(btnTentando).toHaveAttribute("aria-disabled", "true");
    await user.click(btnTentando);
    expect(onTentarDeNovo).not.toHaveBeenCalled();
  });
});
