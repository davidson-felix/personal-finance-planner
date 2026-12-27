import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CurrencyCell } from "@/components/currency-cell/CurrencyCell";
import { definirOculto } from "@/lib/privacidade";
import { DockIntermediario } from "@/routes/VisaoGeral/DockIntermediario";
import type { ContaSaida } from "@/types/domain";
import { FaixaResumo } from "@/routes/Carteira/FaixaResumo";

vi.mock("@/lib/tauri", () => ({ invokeCommand: vi.fn(async () => null) }));

/** Dinheiro como o formatador escreve (símbolo da moeda e número) e número pt-BR com centavos. */
const PADRAO_DINHEIRO = /R\$\s?\d|US\$\s?\d|\d{1,3}(\.\d{3})*,\d{2}/;

afterEach(() => act(() => definirOculto(false)));

function montar(elemento: React.ReactElement) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <MemoryRouter>{elemento}</MemoryRouter>
    </QueryClientProvider>,
  );
}

const CONTA: ContaSaida = {
  id: "c1", entidadeChave: null, entidadeNome: "Internet", categoria: "Outros", competenciaAno: "2026",
  competenciaMes: "OUT", competenciaOrigem: "pasta", parcela: null, arquivos: [], valorFinal: 129_90,
  previstoCentavos: null, vencimento: "2026-10-30", descontoValor: null, descontoAte: null, origem: null,
  consolidado: false, valoresDivergentes: false, confiancaBaixa: false, observacao: null,
  observacaoManual: null, statusManual: null, naoClassificado: false, avulso: false,
};

const ANALISES_FIXTURE = {
  contas: [CONTA],
  metas: { Outros: 500_00 },
  mediaGasto: 129_90,
  hoje: new Date(2026, 9, 27),
};

const TELAS: [string, React.ReactElement, string | null][] = [
  [
    "dock intermediário (sobra) da Visão Geral",
    <DockIntermediario
      key="dock-sobra"
      sobraCentavos={1527_46}
      mostrarProximas
      depois={[CONTA]}
      pagas={1}
      total={2}
      hoje={new Date(2026, 9, 27)}
      aoPriorizar={() => {}}
      mostrarAnalise
      analises={ANALISES_FIXTURE}
    />,
    "Sobra",
  ],
  [
    "dock intermediário (próximas) da Visão Geral",
    <DockIntermediario
      key="dock-prox"
      sobraCentavos={null}
      mostrarProximas
      depois={[CONTA]}
      pagas={1}
      total={2}
      hoje={new Date(2026, 9, 27)}
      aoPriorizar={() => {}}
      mostrarAnalise={false}
      analises={ANALISES_FIXTURE}
    />,
    "Próximas",
  ],
  ["célula de dinheiro", <CurrencyCell key="cc" centavos={98_765} />, null],
  [
    "faixa de resumo da Carteira (patrimônio, IR e aporte)",
    <FaixaResumo
      key="tp"
      totalCentavos={120_000_00}
      liquidoCentavos={118_500_00}
      lucroCentavosBrl={9_000_00}
      retornoBp={810}
      carregandoPatrimonio={false}
      capacidadeAporteCentavos={2_000_00}
      sugestao={{ classes: [], classePrioritaria: "Renda Fixa", valorSugeridoCentavos: 2_000_00 }}
      carregandoAporte={false}
      onRegistrarAporte={() => {}}
    />,
    null,
  ],
];

describe("varredura de privacidade", () => {
  it.each(TELAS)("com_privacidade_ligada_nenhum_texto_da_tela_casa_com_dinheiro: %s", (_nome, elemento, botaoAbrir) => {
    const { container, getByRole } = montar(elemento);
    if (botaoAbrir) {
      fireEvent.click(getByRole("button", { name: new RegExp(botaoAbrir) }));
    }
    // Controle: sem a máscara a tela mostra dinheiro, então o padrão e a fixture valem.
    expect(container.textContent).toMatch(PADRAO_DINHEIRO);

    // Liga com a tela já aberta: prova a reatividade, não só a renderização inicial.
    act(() => definirOculto(true));
    expect(container.textContent).not.toMatch(PADRAO_DINHEIRO);
    expect(container.textContent).toContain("••••");
    for (const el of container.querySelectorAll("[aria-label]")) {
      expect(el.getAttribute("aria-label")).not.toMatch(PADRAO_DINHEIRO);
    }

    act(() => definirOculto(false));
    expect(container.textContent).toMatch(PADRAO_DINHEIRO);
  });

});
