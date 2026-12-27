import { Profiler } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { criarQueryClient } from "@/lib/queryClient";
import type { ContaSaida } from "@/types/domain";
import { formatCentavos } from "@/lib/format";
import { comparativoOrcamento, contaDoMes, slugCategoria } from "@/lib/orcamento";
import { Orcamentos } from "./Orcamentos";

/*
 * Orçamento de renders da rota Orçamentosçamentos.md, seção 9).
 * Baseline em 87699a1: abertura 26 células; salvar 1 meta 28 (12 linhas); 1 conta muda 26;
 * salvar receita 2; ‹ › em mês não visitado mostra "Carregando…". Lista pela data (redesenho,
 * item 7): 15 linhas, gasto + disponível nas 12 com meta e só o gasto nas 3 sem meta = 27.
 */

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: vi.fn().mockResolvedValue(() => {}) }),
}));

let celulas = 0;
let valoresCelulas: (number | null)[] = [];
let commits = 0;
let ipc: { cmd: string; args?: Record<string, unknown> }[] = [];
let contasPorMes: Record<string, ContaSaida[]> = {};
let metas: Record<string, number> = {};
let receita: number | null = null;
let atrasoScanMonthMs = 0;

vi.mock("@/components/currency-cell/CurrencyCell", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/components/currency-cell/CurrencyCell")>();
  function Contador(props: Parameters<typeof mod.CurrencyCell>[0]) {
    celulas++;
    valoresCelulas.push(props.centavos);
    return <mod.CurrencyCell {...props} />;
  }
  return { ...mod, CurrencyCell: Contador };
});

vi.mock("@/lib/tauri", () => ({
  invokeCommand: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    ipc.push({ cmd, args });
    // Cópia a cada chamada, como o IPC real: objetos novos com o mesmo conteúdo.
    const copia = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
    switch (cmd) {
      case "scan_list_years":
        return ["2026"];
      case "scan_list_months":
        return ["AGO", "SET"];
      case "scan_month":
        if (atrasoScanMonthMs > 0) await new Promise((r) => setTimeout(r, atrasoScanMonthMs));
        return copia(contasPorMes[String(args?.mes)] ?? []);
      case "orcamento_read":
        return copia({ metas, receitaMensalPrevista: receita });
      case "orcamento_save":
        metas = { ...metas, [String(args?.categoria)]: args?.valorCentavos as number };
        return copia({ ok: true, erro: null, orcamento: { metas, receitaMensalPrevista: receita } });
      case "orcamento_receita_save":
        receita = args?.valorCentavos as number | null;
        return copia({ ok: true, erro: null, orcamento: { metas, receitaMensalPrevista: receita } });
      case "renda_extra_listar":
        return copia({ linhas: [], aConfirmar: [] });
      default:
        return null;
    }
  }),
}));

const CATEGORIAS = Array.from({ length: 15 }, (_, i) => `Cat${String(i + 1).padStart(2, "0")}`);
/** Realizado único por categoria, terminado em 07: não colide com saldo nem total. */
const realizadoDe = (categoria: string) => (CATEGORIAS.indexOf(categoria) + 1) * 100_00 + 7;

function conta(id: string, categoria: string, mes: string, valorFinal: number): ContaSaida {
  return {
    id,
    entidadeChave: `e-${id}`,
    entidadeNome: `Conta ${id}`,
    categoria,
    competenciaAno: "2026",
    competenciaMes: mes,
    competenciaOrigem: "pasta",
    parcela: null,
    arquivos: [],
    valorFinal,
    previstoCentavos: null,
    vencimento: null,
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
  };
}

function renderizarRota(queryClient: QueryClient) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Profiler id="orcamentos" onRender={() => commits++}>
          <Orcamentos />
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
  const i = ipc.length;
  return {
    celulas: () => celulas - c,
    valores: () => valoresCelulas.slice(v),
    commits: () => commits - k,
    ipc: () => ipc.slice(i).map((x) => x.cmd),
    chamadas: () => ipc.slice(i),
  };
}

/** `formatCentavos` usa espaço não separável; a Testing Library normaliza o texto da tela para espaço comum. */
const naTela = (centavos: number) => formatCentavos(centavos).replace(/\u00a0/g, " ");

/** A meta mora no detalhe da linha: abre e espera assentar. */
async function abrirDetalhe(categoria: string) {
  fireEvent.click(document.querySelector<HTMLElement>(`button[data-categoria="${categoria}"]`)!);
  await assentar();
}

/** Valores de `realizado` das categorias que NÃO deveriam re-renderizar. */
function realizadosDeOutras(...mudaram: string[]) {
  return new Set(CATEGORIAS.filter((c) => !mudaram.includes(c)).map(realizadoDe));
}

/** Observa o DOM e diz se "Carregando…" apareceu em algum momento. */
function vigiarCarregando() {
  let viu = false;
  const obs = new MutationObserver(() => {
    if (screen.queryByText("Carregando…")) viu = true;
  });
  obs.observe(document.body, { subtree: true, childList: true, characterData: true });
  return () => {
    obs.disconnect();
    return viu;
  };
}

describe("Orçamentos: orçamento de renders", () => {
  beforeEach(() => {
    celulas = 0;
    valoresCelulas = [];
    commits = 0;
    ipc = [];
    atrasoScanMonthMs = 0;
    contasPorMes = {
      SET: CATEGORIAS.map((c, i) => conta(`set-${i}`, c, "SET", realizadoDe(c))),
      AGO: CATEGORIAS.map((c, i) => conta(`ago-${i}`, c, "AGO", 90_00 + i)),
    };
    metas = Object.fromEntries(CATEGORIAS.slice(0, 12).map((c, i) => [c, 150_00 + i * 10_00]));
    receita = 5000_00;
  });

  it("O1: abertura a frio monta 15 linhas (12 com meta) com 6 IPC (a sexta é a renda extra do mês)", async () => {
    const m = marcar();
    await abrir();
    expect(m.celulas()).toBe(27);
    expect([...m.ipc()].sort()).toEqual(["orcamento_read", "renda_do_ano", "renda_extra_listar", "scan_list_months", "scan_list_years", "scan_month"]);
  });

  it("O2: 5 teclas no campo de meta não re-renderizam nenhuma célula", async () => {
    await abrir();
    await abrirDetalhe("Cat01");
    const m = marcar();
    const campo = screen.getByLabelText("Meta de Cat01");
    for (const t of ["1", "12", "123", "1234", "12345"]) fireEvent.change(campo, { target: { value: t } });
    await assentar();
    expect(m.celulas()).toBe(0);
    expect(m.ipc()).toEqual([]);
  });

  it("O3: 5 teclas na receita não re-renderizam nenhuma célula", async () => {
    await abrir();
    fireEvent.click(screen.getByLabelText("Editar receita"));
    await assentar();
    const m = marcar();
    const campo = screen.getByLabelText("Receita mensal prevista");
    for (const t of ["6", "60", "600", "6000", "60000"]) fireEvent.change(campo, { target: { value: t } });
    await assentar();
    expect(m.celulas()).toBe(0);
    expect(m.ipc()).toEqual([]);
  });

  it("O4: salvar a meta de 1 categoria ⇒ só essa linha re-renderiza e mostra o saldo novo", async () => {
    await abrir();
    await abrirDetalhe("Cat05");
    const m = marcar();
    const campo = screen.getByLabelText("Meta de Cat05");
    fireEvent.change(campo, { target: { value: "999,00" } });
    fireEvent.blur(campo);
    await assentar();
    const outras = realizadosDeOutras("Cat05");
    expect(m.valores().filter((v) => v != null && outras.has(v))).toEqual([]);
    expect(m.celulas()).toBeGreaterThanOrEqual(2);
    expect(m.celulas()).toBeLessThanOrEqual(10);
    expect(m.ipc()).toEqual(["orcamento_save"]);
    const linha = document.getElementById(`orc-linha-${slugCategoria("Cat05")}`);
    expect(linha).toHaveTextContent(naTela(999_00 - realizadoDe("Cat05")));
  });

  it("O5: 1 conta muda de valor ⇒ só a linha da categoria re-renderiza e mostra o valor novo", async () => {
    const { queryClient } = await abrir();
    const m = marcar();
    contasPorMes.SET = contasPorMes.SET.map((c) => (c.categoria === "Cat01" ? { ...c, valorFinal: 3333_07 } : c));
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["scan"] });
    });
    await assentar();
    // Cat01 passa a ser a primeira da lista e leva a parada de Tab, que estava na Cat12.
    const outras = realizadosDeOutras("Cat01", "Cat12");
    expect(m.valores().filter((v) => v != null && outras.has(v))).toEqual([]);
    expect(m.celulas()).toBeGreaterThanOrEqual(2);
    expect(m.celulas()).toBeLessThanOrEqual(6);
    const linha = document.getElementById(`orc-linha-${slugCategoria("Cat01")}`);
    expect(linha).toHaveTextContent(naTela(3333_07));
  });

  it("O6: salvar a receita não re-renderiza a tabela e mostra o valor sem destino novo", async () => {
    await abrir();
    fireEvent.click(screen.getByLabelText("Editar receita"));
    await assentar();
    const m = marcar();
    const campo = screen.getByLabelText("Receita mensal prevista");
    fireEvent.change(campo, { target: { value: "9.000,00" } });
    fireEvent.keyDown(campo, { key: "Enter" });
    await assentar();
    expect(m.celulas()).toBe(0);
    expect(m.ipc()).toEqual(["orcamento_receita_save", "renda_do_ano"]);
    const semDestino = contaDoMes(comparativoOrcamento(contasPorMes.SET, metas), 9000_00)?.semDestino ?? NaN;
    // Negativo aparece sem sinal, como «R$ X destinados além da receita».
    expect(semDestino).toBeLessThan(0);
    expect(screen.getByText(naTela(-semDestino))).toBeInTheDocument();
    expect(screen.getByText("destinados além da receita")).toBeInTheDocument();
  });

  it("O7: invalidar o scan com o mesmo conteúdo não gera commit", async () => {
    const { queryClient } = await abrir();
    const m = marcar();
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["scan"] });
    });
    await assentar();
    expect(m.commits()).toBe(0);
  });

  it("O8: abrir o detalhe de uma linha não re-renderiza as outras", async () => {
    await abrir();
    const m = marcar();
    await abrirDetalhe("Cat15");
    const outras = realizadosDeOutras("Cat15");
    expect(m.valores().filter((v) => v != null && outras.has(v))).toEqual([]);
    expect(m.celulas()).toBeLessThanOrEqual(2);
    expect(screen.getByLabelText("Meta de Cat15")).toBeInTheDocument();
  });

  it("O9: hover em ‹ pré-carrega o mês e o clique não mostra Carregando", async () => {
    await abrir();
    atrasoScanMonthMs = 60;
    const botao = screen.getByLabelText("Mês anterior");
    const hover = marcar();
    fireEvent.pointerEnter(botao);
    fireEvent.focus(botao);
    await assentar();
    expect(hover.chamadas().some((x) => x.cmd === "scan_month" && x.args?.mes === "AGO")).toBe(true);
    const clique = marcar();
    const parar = vigiarCarregando();
    fireEvent.click(botao);
    await assentar();
    expect(parar()).toBe(false);
    expect(clique.ipc()).toEqual([]);
  });

  it("O10: voltar à aba com cache quente não faz IPC nem mostra Carregando", async () => {
    const { queryClient, tela } = await abrir();
    tela.unmount();
    const m = marcar();
    const parar = vigiarCarregando();
    renderizarRota(queryClient);
    await assentar();
    expect(parar()).toBe(false);
    expect(m.ipc()).toEqual([]);
  });
});
