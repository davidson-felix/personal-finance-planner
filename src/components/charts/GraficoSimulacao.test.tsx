import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatarEixoMeses } from "@/lib/format";
import { ticksDoEixoMeses } from "./eixoTempo";
import { GraficoSimulacao, type SerieGrafico } from "./GraficoSimulacao";

const SERIES: SerieGrafico[] = [
  { chave: "saldo", rotulo: "Saldo", cor: 1, area: true },
  { chave: "aportado", rotulo: "Você aportou", cor: 2, tracejada: true },
  { chave: "cdi", rotulo: "No CDI (bruto)", cor: 5, inicialmenteOculta: true },
];

/** 5 anos; o CDI termina muito acima do saldo — ligá-lo tem de reescalar o eixo Y. */
const DADOS = [0, 12, 24, 36, 48, 60].map((mes) => ({
  mes,
  saldo: 500_000 + mes * 60_000,
  aportado: 500_000 + mes * 50_000,
  cdi: 500_000 + mes * 800_000,
}));

beforeEach(() => {
  localStorage.clear();
  // jsdom não tem layout: o ResponsiveContainer mede 0×0 e não desenha nada.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({ width: 640, height: 224 }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderizar(series = SERIES, idPersistencia: string | undefined = "teste") {
  return render(
    <GraficoSimulacao
      titulo="Evolução do saldo"
      dados={DADOS}
      chaveX="mes"
      formatarEixoX={formatarEixoMeses(60)}
      ticksX={ticksDoEixoMeses(60)}
      formatarX={(m) => `mês ${m}`}
      series={series}
      idPersistencia={idPersistencia}
    />,
  );
}

const botao = (nome: RegExp) => screen.getByRole("button", { name: nome });
const ticksY = (container: HTMLElement) =>
  Array.from(container.querySelectorAll("text.recharts-cartesian-axis-tick-value[orientation=left]")).map((t) => t.textContent);
const cabecalhosTabela = () => within(screen.getByRole("table")).getAllByRole("columnheader").map((c) => c.textContent);

describe("GraficoSimulacao — legenda que liga e desliga séries", () => {
  it("toda série visível é desenhada com a cor da paleta (regressão: só a 1ª aparecia)", () => {
    const { container } = renderizar();
    const tracos = Array.from(container.querySelectorAll(".recharts-line-curve, .recharts-area-curve"));
    expect(tracos.map((t) => t.getAttribute("stroke"))).toEqual(["var(--color-serie-1)", "var(--color-serie-2)"]);
  });

  it("eixo X de 5 anos marca todo ano, com o 2º incluído", () => {
    const { container } = renderizar();
    const rotulos = Array.from(container.querySelectorAll("text.recharts-cartesian-axis-tick-value[orientation=bottom]")).map(
      (t) => t.textContent,
    );
    expect(rotulos).toEqual(["0a", "1a", "2a", "3a", "4a", "5a"]);
  });

  it("clique liga a série desligada e o eixo Y reescala com ela", () => {
    const { container } = renderizar();
    const cdi = botao(/No CDI/);
    expect(cdi).toHaveAttribute("aria-pressed", "false");
    const antes = ticksY(container);

    fireEvent.click(cdi);

    expect(cdi).toHaveAttribute("aria-pressed", "true");
    expect(container.querySelectorAll(".recharts-line-curve")).toHaveLength(2);
    expect(ticksY(container)).not.toEqual(antes);
  });

  it("pelo teclado: Tab chega ao botão e Enter/Espaço alternam (botão nativo)", () => {
    renderizar();
    const aportou = botao(/Você aportou/);
    aportou.focus();
    expect(aportou).toHaveFocus();
    // Enter e Espaço num <button> nativo disparam `click`; o jsdom não sintetiza isso, então o clique representa as teclas.
    fireEvent.keyDown(aportou, { key: "Enter" });
    fireEvent.click(aportou);
    expect(aportou).toHaveAttribute("aria-pressed", "false");
    expect(aportou.tagName).toBe("BUTTON");
    expect(aportou).not.toHaveAttribute("tabindex", "-1");
  });

  it("a última série visível não desliga", () => {
    renderizar();
    fireEvent.click(botao(/Você aportou/));
    const saldo = botao(/^Saldo/);
    expect(saldo).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(saldo);
    expect(saldo).toHaveAttribute("aria-pressed", "true");
  });

  it("tabela e tooltip seguem só as séries visíveis", () => {
    renderizar();
    fireEvent.click(botao(/Você aportou/));
    fireEvent.click(botao(/No CDI/));
    fireEvent.click(screen.getByRole("button", { name: "Ver tabela" }));
    expect(cabecalhosTabela()).toEqual(["Quando", "Saldo", "No CDI (bruto)"]);
  });

  // decisão D-CALC-14 de 18/11/2026: cabeçalhos de tabela têm scope="col" e TabelaCompleta declara aria-rowcount
  it("D-CALC-14: tabela acessível declara scope=col em todos os <th> e aria-rowcount na <table>", () => {
    renderizar();
    fireEvent.click(screen.getByRole("button", { name: "Ver tabela" }));
    const tabela = screen.getByRole("table");
    expect(tabela).toHaveAttribute("aria-rowcount", String(DADOS.length + 1));
    const ths = within(tabela).getAllByRole("columnheader");
    expect(ths.length).toBeGreaterThan(0);
    for (const th of ths) {
      expect(th).toHaveAttribute("scope", "col");
    }
  });

  it("série sem dado hoje fica desabilitada, com o motivo, e nunca desenhada", () => {
    const semTaxa = SERIES.map((s) => (s.chave === "cdi" ? { ...s, inicialmenteOculta: false, indisponivel: "sem taxa hoje" } : s));
    const { container } = renderizar(semTaxa);
    const cdi = botao(/No CDI.*sem taxa hoje/);
    expect(cdi).toBeDisabled();
    expect(cdi).toHaveAttribute("aria-pressed", "false");
    expect(container.querySelectorAll(".recharts-line-curve")).toHaveLength(1);
  });

  it("a escolha fica lembrada por gráfico e sobrevive sem localStorage", () => {
    const { unmount } = renderizar();
    fireEvent.click(botao(/No CDI/));
    unmount();
    renderizar();
    expect(botao(/No CDI/)).toHaveAttribute("aria-pressed", "true");

    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("bloqueado");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("bloqueado");
    });
    const { unmount: fechar } = renderizar(SERIES, "outro");
    const botoes = screen.getAllByRole("button", { name: /Você aportou/ });
    fireEvent.click(botoes[botoes.length - 1]);
    fechar();
  });
});
