import { type ComponentProps, memo, Profiler } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { formatCentavos } from "@/lib/format";
import { criarQueryClient } from "@/lib/queryClient";
import type { PosicaoComCotacao, TipoAtivo } from "@/types/domain";
import { Carteira } from "./Carteira";

function participacaoBp(parteCentavos: number, totalCentavos: number): number | null {
  if (totalCentavos <= 0) return null;
  return Math.trunc((parteCentavos * 10000) / totalCentavos);
}

/*
 * Orçamento de renders da rota Carteira, seção 9).
 * Baseline em 685e48c: abertura 13 células; tick do relógio 1 célula + 1 render da tabela;
 * abrir um diálogo 1 célula + 1 render da tabela; Atualizar com 1 ativo mudando (aba Geral)
 * 13 células (11 linhas paradas); 5 teclas na Quantidade do Novo ativo = 5 renders da BuscaAtivo.
 */

let celulas = 0;
let valoresCelulas: (number | null)[] = [];
let commits = 0;
let rendersTabela = 0;
let rendersBusca = 0;
let ipc: { cmd: string; args?: Record<string, unknown> }[] = [];
let posicoesServidor: PosicaoComCotacao[] = [];
let posicoesAposAtualizar: PosicaoComCotacao[] = [];
let mudarRelogio: ((agora: Date) => void) | null = null;

// O relógio real só anda a cada 60 s: o mock devolve o mesmo comportamento (um `Date` novo por
// tick) e deixa o teste avançá-lo na hora.
vi.mock("@/hooks/useAgora", async (importOriginal) => {
  const { useState } = await import("react");
  return {
    ...(await importOriginal<typeof import("@/hooks/useAgora")>()),
    useAgora: () => {
      const [agora, setAgora] = useState(() => new Date());
      mudarRelogio = setAgora;
      return agora;
    },
  };
});

vi.mock("@/hooks/useCapacidadeAporte", () => ({
  useCapacidadeAporteMesAtual: () => ({
    capacidadeAporteCentavos: 300_000,
    saldoNaContaCentavos: 300_000,
    carregando: false,
  }),
}));

vi.mock("@/components/currency-cell/CurrencyCell", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/components/currency-cell/CurrencyCell")>();
  function Contador(props: Parameters<typeof mod.CurrencyCell>[0]) {
    celulas++;
    valoresCelulas.push(props.centavos);
    return <mod.CurrencyCell {...props} />;
  }
  return { ...mod, CurrencyCell: Contador };
});

// Os três filhos diretos de `Carteira` são `memo`: o wrapper também é `memo` (mesma comparação
// rasa), senão contaria o render do pai e não o do filho.
vi.mock("./TabelaPosicoes", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./TabelaPosicoes")>();
  const Contada = memo(function Contada(props: Parameters<typeof mod.TabelaPosicoes>[0]) {
    rendersTabela++;
    return <mod.TabelaPosicoes {...props} />;
  });
  return { ...mod, TabelaPosicoes: Contada };
});

// `BuscaAtivo` agora é `memo`: o wrapper também é `memo` (mesma comparação rasa).
vi.mock("./BuscaAtivo", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./BuscaAtivo")>();
  const Contada = memo(function Contada(props: ComponentProps<typeof mod.BuscaAtivo>) {
    rendersBusca++;
    return <mod.BuscaAtivo {...props} />;
  });
  return { ...mod, BuscaAtivo: Contada };
});

const CLASSES = [
  { classe: "Renda Fixa", valorAtualCentavosBrl: 100, atualBp: 2000, alvoBp: 2000, desvioBp: 0 },
  { classe: "Ações BR", valorAtualCentavosBrl: 100, atualBp: 3000, alvoBp: 3000, desvioBp: 0 },
  { classe: "FIIs", valorAtualCentavosBrl: 100, atualBp: 2000, alvoBp: 2000, desvioBp: 0 },
  { classe: "Internacional", valorAtualCentavosBrl: 100, atualBp: 2000, alvoBp: 2000, desvioBp: 0 },
  { classe: "Cripto", valorAtualCentavosBrl: 100, atualBp: 1000, alvoBp: 1000, desvioBp: 0 },
];
const SUGESTAO = { classes: CLASSES, classePrioritaria: "Ações BR", valorSugeridoCentavos: 50_000 };

vi.mock("@/lib/tauri", () => ({
  invokeCommand: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    ipc.push({ cmd, args });
    // Cópia a cada chamada, como o IPC real: objetos novos com o mesmo conteúdo.
    const copia = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
    switch (cmd) {
      case "portfolio_listar":
        return copia(posicoesServidor);
      case "calcular_sugestao_aportes":
        return copia(SUGESTAO);
      case "portfolio_atualizar_cotacoes":
        posicoesServidor = posicoesAposAtualizar;
        return copia({ atualizados: 1, falhas: [], posicoes: posicoesServidor });
      case "portfolio_metas_salvar":
        return copia({ ok: true, erro: null, sugestao: SUGESTAO });
      case "portfolio_buscar_ativos":
      case "portfolio_titulos_tesouro":
        return [];
      default:
        return null;
    }
  }),
}));

/** 12 ativos: TCK01–05 ações, TCK06–07 FIIs (Ações BR = 5), TCK08 ETF US, TCK09 BDR, TCK10–11 Tesouro, TCK12 cripto. */
const TIPOS: TipoAtivo[] = [
  "acao", "acao", "acao", "acao", "acao", "fii", "fii", "etf_us", "bdr", "tesouro_direto", "tesouro_direto", "cripto",
];
/** Valor único por ativo, terminado em 07: não colide com o total nem com preço médio. */
const valorDe = (i: number) => (i + 1) * 100_000 + 7;
const VALOR_NOVO_TCK01 = 999_007;

function posicao(i: number, tipo: TipoAtivo): PosicaoComCotacao {
  const valor = valorDe(i);
  return {
    id: `p${i}`,
    tipo,
    ticker: `TCK${String(i + 1).padStart(2, "0")}`,
    tickerGlobal: null,
    quantidadeMicros: 1_000_000,
    precoMedioCentavos: valor - 5_000,
    moeda: "BRL",
    precoAtualCentavos: valor,
    valorAtualCentavos: valor,
    valorAtualCentavosBrl: valor,
    lucroPrejuizoCentavosBrl: 5_000,
    // Cinco minutos atrás: o rótulo "cotações há N min" anda com o relógio.
    cotacaoObtidaEm: new Date(Date.now() - 5 * 60_000).toISOString(),
    cotacaoFonteNome: "Fonte de teste",
    cotacaoFonteUrl: "https://exemplo.test",
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
  };
}

const totalDe = (posicoes: PosicaoComCotacao[]) => posicoes.reduce((s, p) => s + (p.valorAtualCentavosBrl ?? 0), 0);

function renderizarRota(queryClient: QueryClient) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/carteira"]}>
        <Profiler id="carteira" onRender={() => commits++}>
          <Carteira />
        </Profiler>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Espera a tela ficar quieta: 150 ms sem commit nem IPC novo (limite 10 s). */
async function assentar() {
  let quietos = 0;
  let ultimo = `${commits}|${ipc.length}`;
  for (let i = 0; quietos < 6; i++) {
    if (i >= 400) throw new Error("assentar: a tela não ficou quieta em 10 s");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });
    const atual = `${commits}|${ipc.length}`;
    quietos = atual === ultimo ? quietos + 1 : 0;
    ultimo = atual;
  }
}

async function abrir() {
  const queryClient = criarQueryClient();
  const tela = renderizarRota(queryClient);
  await assentar();
  return { queryClient, tela };
}

/** Deltas a partir deste instante. */
function marcar() {
  const c = celulas;
  const v = valoresCelulas.length;
  const k = commits;
  const t = rendersTabela;
  const b = rendersBusca;
  const i = ipc.length;
  return {
    celulas: () => celulas - c,
    valores: () => valoresCelulas.slice(v),
    commits: () => commits - k,
    tabela: () => rendersTabela - t,
    busca: () => rendersBusca - b,
    ipc: () => ipc.slice(i).map((x) => x.cmd),
  };
}

/** `formatCentavos` usa espaço não separável; a Testing Library normaliza o texto da tela para espaço comum. */
const naTela = (centavos: number) => formatCentavos(centavos).replace(/ /g, " ");

describe("Carteira: orçamento de renders", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    celulas = 0;
    valoresCelulas = [];
    commits = 0;
    rendersTabela = 0;
    rendersBusca = 0;
    ipc = [];
    posicoesServidor = TIPOS.map((t, i) => posicao(i, t));
    // Só o TCK01 muda de valor no "Atualizar".
    posicoesAposAtualizar = posicoesServidor.map((p, i) =>
      i === 0
        ? {
            ...p,
            precoAtualCentavos: VALOR_NOVO_TCK01,
            valorAtualCentavos: VALOR_NOVO_TCK01,
            valorAtualCentavosBrl: VALOR_NOVO_TCK01,
          }
        : p,
    );
  });
  // U7: sem a linha Total no rodapé em Todos os ativos, monta 12 células (uma por ativo) em vez de 13.
  it("R1: abertura a frio monta 12 linhas (12 células, sem Total na aba Geral) com 3 IPC", async () => {
    const m = marcar();
    await abrir();
    expect(m.celulas()).toBe(12);
    // portfolio_status_b3 (item 18 da B3): faixa do aviso, última importação e pendências.
    expect([...m.ipc()].sort()).toEqual(["calcular_sugestao_aportes", "portfolio_listar", "portfolio_status_b3"]);
  });

  it("R2: 5 teclas na meta de uma classe não re-renderizam patrimônio, tabela nem células", async () => {
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: /Mais opções|⋯/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Editar metas" }));
    await assentar();
    const m = marcar();
    const campo = screen.getByLabelText("Meta de Renda Fixa (%)");
    for (const t of ["2", "25", "2", "20", "2"]) fireEvent.change(campo, { target: { value: t } });
    await assentar();
    expect(m.celulas()).toBe(0);
    expect(m.tabela()).toBe(0);
    expect(m.ipc()).toEqual([]);
  });

  it("R3: salvar as metas faz 1 IPC e não re-renderiza tabela nem células", async () => {
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: /Mais opções|⋯/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Editar metas" }));
    await assentar();
    fireEvent.change(screen.getByLabelText("Meta de Renda Fixa (%)"), { target: { value: "30" } });
    fireEvent.change(screen.getByLabelText("Meta de Ações BR (%)"), { target: { value: "20" } });
    const m = marcar();
    fireEvent.click(screen.getByRole("button", { name: "Salvar metas" }));
    await assentar();
    expect(m.ipc()).toEqual(["portfolio_metas_salvar"]);
    expect(m.celulas()).toBe(0);
    expect(m.tabela()).toBe(0);
  });

  it("R4: invalidar as posições com o mesmo conteúdo não gera commit", async () => {
    const { queryClient } = await abrir();
    const m = marcar();
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["portfolio"] });
    });
    await assentar();
    expect(m.commits()).toBe(0);
    expect(m.celulas()).toBe(0);
  });

  it("R5: voltar à rota com cache quente não faz IPC", async () => {
    const { queryClient, tela } = await abrir();
    tela.unmount();
    const m = marcar();
    renderizarRota(queryClient);
    await assentar();
    expect(m.ipc()).toEqual([]);
    expect(screen.getByText("TCK01")).toBeInTheDocument();
  });

  it("R6: o tick do relógio (60 s) só troca o rótulo: 0 células, 0 renders de tabela e patrimônio", async () => {
    await abrir();
    expect(screen.getByText("cotações há 5 min")).toBeInTheDocument();
    const m = marcar();
    act(() => mudarRelogio?.(new Date(Date.now() + 3 * 60_000)));
    await assentar();
    expect(screen.getByText("cotações há 8 min")).toBeInTheDocument();
    expect(m.celulas()).toBe(0);
    expect(m.tabela()).toBe(0);
  });

  it("R7: abrir Novo ativo e Editar não re-renderizam a tabela nem as células", async () => {
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: "TCK12" }));
    await assentar();
    const m = marcar();
    fireEvent.click(screen.getByRole("button", { name: /Mais opções|⋯/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Novo ativo" }));
    await assentar();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    await assentar();
    fireEvent.click(screen.getByRole("button", { name: "Editar TCK12" }));
    await assentar();
    expect(m.celulas()).toBe(0);
    expect(m.tabela()).toBe(0);
  });

  // U7: sem a linha Total em Todos os ativos, apenas a célula do ativo alterado re-renderiza (1 célula em vez de 2).
  it("R8: Atualizar com 1 ativo mudando (Todos os ativos) ⇒ só essa linha re-renderiza", async () => {
    await abrir();
    const m = marcar();
    fireEvent.click(screen.getByRole("button", { name: /Mais opções|⋯/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Atualizar cotações/ }));
    await assentar();
    const parados = new Set(TIPOS.map((_, i) => valorDe(i)).filter((v) => v !== valorDe(0)));
    expect(m.valores().filter((v) => v != null && parados.has(v))).toEqual([]);
    expect(m.celulas()).toBe(1);
    expect(m.valores()).toEqual([VALOR_NOVO_TCK01]);
    expect(screen.getAllByText(naTela(VALOR_NOVO_TCK01)).length).toBeGreaterThanOrEqual(1);
  });

  it("R9: Atualizar na classe Ações BR ⇒ só linhas cujo valor ou fatia mudou, com a fatia nova na tela", async () => {
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: /^Ações BR/ }));
    await assentar();
    const m = marcar();
    fireEvent.click(screen.getByRole("button", { name: /Mais opções|⋯/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Atualizar cotações/ }));
    await assentar();
    const totalAntes = totalDe(TIPOS.map((t, i) => posicao(i, t)));
    const totalDepois = totalDe(posicoesAposAtualizar);
    const acoesBr = [0, 1, 2, 3, 4];
    const esperadas = new Set(
      acoesBr
        .filter((i) => {
          const antes = valorDe(i);
          const depois = i === 0 ? VALOR_NOVO_TCK01 : antes;
          return depois !== antes || participacaoBp(depois, totalDepois) !== participacaoBp(antes, totalAntes);
        })
        .map((i) => (i === 0 ? VALOR_NOVO_TCK01 : valorDe(i))),
    );
    const totalAcoesBr = acoesBr.reduce((s, i) => s + (i === 0 ? VALOR_NOVO_TCK01 : valorDe(i)), 0);
    const paradas = new Set(acoesBr.map(valorDe).filter((v) => !esperadas.has(v)));
    expect(m.valores().filter((v) => v != null && v !== totalAcoesBr && paradas.has(v))).toEqual([]);
    expect(screen.getAllByText(naTela(VALOR_NOVO_TCK01)).length).toBeGreaterThanOrEqual(1);
  });

  it("R10: 5 teclas na Quantidade do Novo ativo não re-renderizam a busca de ativo", async () => {
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: /Mais opções|⋯/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Novo ativo" }));
    await assentar();
    const m = marcar();
    const campo = screen.getByLabelText("Quantidade");
    for (const t of ["1", "12", "123", "1234", "12345"]) fireEvent.change(campo, { target: { value: t } });
    await assentar();
    expect(m.busca()).toBe(0);
    expect(m.tabela()).toBe(0);
    expect(campo).toHaveValue("12345");
  });
});
