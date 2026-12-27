/**
 * Tabela de medição antes (React Profiler, jsdom, Evidências):
 *
 * NOTA: Para gravar a medição em disco<nome>.txt),
 * defina a variável de ambiente MEDICAO_NOME (obrigatória para gravar; sem ela o
 * teste afere as métricas e asserções mas não grava nenhum arquivo em disco).
 *
 * | Interação | Componente | Commits | Total (ms) | Pior commit (ms) |
 * |---|---|---|---|---|
 * | A. abertura, 12 ativos | `Carteira` (rota inteira) | 4 | 34,8 | 31,7 |
 * | | `TabelaPosicoes` | 1 | 25,2 | 25,2 |
 * | | `PatrimonioAlocacao` | 2 | 2,2 | 1,9 |
 * | A'. abertura, 200 ativos | `TabelaPosicoes` | 1 | 378,4 | 378,4 |
 * | B. trocar aba Geral → Brasil (7 linhas) | `TabelaPosicoes` | 1 | 16,6 | 16,6 |
 * | C. "Atualizar" com 1 ativo mudando | `Carteira` | 1 | 15,5 | 15,5 |
 * | | `TabelaPosicoes` | 1 | 11,7 | 11,7 |
 * | D. abrir "Novo ativo" | `NovoAtivoDialog` | 13 | 20,3 | 8,6 |
 * | E. 5 teclas na Quantidade | `NovoAtivoDialog` | 6 | 30,8 (≈ 6 por tecla) | 7,2 |
 * | F. fechar "Novo ativo" | `Carteira` | 1 | 2,9 | 2,9 |
 * | G. abrir "Editar" | `EditarAtivoDialog` | 6 | 7,0 | 4,8 |
 * | H. fechar "Editar" | `Carteira` | 1 | 3,0 | 3,0 |
 * | I. abrir "Metas" | `PatrimonioAlocacao` | 1 | 3,8 | 3,8 |
 * | J. 5 teclas numa meta | `PatrimonioAlocacao` | 5 | 6,7 (1,3 por tecla) | 1,5 |
 */

import { memo, Profiler, type ProfilerOnRenderCallback } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { criarQueryClient } from "@/lib/queryClient";
import type { PosicaoComCotacao, TipoAtivo } from "@/types/domain";
import { Carteira } from "./Carteira";

type Metrica = { commits: number; totalMs: number; piorCommitMs: number };

const { estado, perfilar } = vi.hoisted(() => {
  type Listener = (id: string, duration: number) => void;
  const reg = {
    listener: null as Listener | null,
    totalCommits: 0,
    totalIpc: 0,
  };

  function perfilarWrapper<P extends object>(id: string, Componente: React.ComponentType<P>) {
    return memo(function Perfilado(props: P) {
      return (
        <Profiler
          id={id}
          onRender={(_id, _phase, actualDuration) => {
            reg.totalCommits++;
            reg.listener?.(id, actualDuration);
          }}
        >
          <Componente {...props} />
        </Profiler>
      );
    });
  }

  return {
    estado: reg,
    perfilar: perfilarWrapper,
  };
});

vi.mock("@/hooks/useCapacidadeAporte", () => ({
  useCapacidadeAporteMesAtual: () => ({
    capacidadeAporteCentavos: 300_000,
    saldoNaContaCentavos: 300_000,
    carregando: false,
  }),
}));

vi.mock("./TabelaPosicoes", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./TabelaPosicoes")>();
  return { ...mod, TabelaPosicoes: perfilar("TabelaPosicoes", mod.TabelaPosicoes) };
});

vi.mock("./NovoAtivoDialog", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./NovoAtivoDialog")>();
  return { ...mod, NovoAtivoDialog: perfilar("NovoAtivoDialog", mod.NovoAtivoDialog) };
});

vi.mock("./EditarAtivoDialog", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./EditarAtivoDialog")>();
  return { ...mod, EditarAtivoDialog: perfilar("EditarAtivoDialog", mod.EditarAtivoDialog) };
});

vi.mock("./VenderAtivoDialog", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./VenderAtivoDialog")>();
  return { ...mod, VenderAtivoDialog: perfilar("VenderAtivoDialog", mod.VenderAtivoDialog) };
});

const CLASSES = [
  { classe: "Renda Fixa", valorAtualCentavosBrl: 100, atualBp: 2000, alvoBp: 2000, desvioBp: 0 },
  { classe: "Ações BR", valorAtualCentavosBrl: 100, atualBp: 3000, alvoBp: 3000, desvioBp: 0 },
  { classe: "FIIs", valorAtualCentavosBrl: 100, atualBp: 2000, alvoBp: 2000, desvioBp: 0 },
  { classe: "Internacional", valorAtualCentavosBrl: 100, atualBp: 2000, alvoBp: 2000, desvioBp: 0 },
  { classe: "Cripto", valorAtualCentavosBrl: 100, atualBp: 1000, alvoBp: 1000, desvioBp: 0 },
];
const SUGESTAO = { classes: CLASSES, classePrioritaria: "Ações BR", valorSugeridoCentavos: 50_000 };

let posicoesServidor: PosicaoComCotacao[] = [];
let posicoesAposAtualizar: PosicaoComCotacao[] = [];

vi.mock("@/lib/tauri", () => ({
  invokeCommand: vi.fn(async (cmd: string) => {
    estado.totalIpc++;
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
      case "portfolio_ativo_criar":
        return copia({ ok: true, id: "novo-id" });
      case "portfolio_buscar_ativos":
      case "portfolio_titulos_tesouro":
        return [];
      default:
        return null;
    }
  }),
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

const TIPOS: TipoAtivo[] = [
  "acao", "acao", "acao", "acao", "acao", "fii", "fii", "etf_us", "bdr", "tesouro_direto", "tesouro_direto", "cripto",
];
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

async function assentar() {
  let quietos = 0;
  let ultimo = `${estado.totalCommits}|${estado.totalIpc}`;
  for (let i = 0; quietos < 5; i++) {
    if (i >= 400) throw new Error("assentar: a tela não ficou quieta em 10 s");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const atual = `${estado.totalCommits}|${estado.totalIpc}`;
    quietos = atual === ultimo ? quietos + 1 : 0;
    ultimo = atual;
  }
}

function mediana(nums: number[]): number {
  if (nums.length === 0) return 0;
  const ordenado = [...nums].sort((a, b) => a - b);
  const meio = Math.floor(ordenado.length / 2);
  return ordenado.length % 2 === 0 ? (ordenado[meio - 1] + ordenado[meio]) / 2 : ordenado[meio];
}

describe("Carteira.perf — régua de medição repetível", () => {
  it("mede commits e durações nas fases A a K (1 aquecimento + 5 rodadas)", async () => {
    const RODADAS = 5;
    const historicoRodadas: Record<string, Record<string, Metrica>>[] = [];

    for (let r = 0; r <= RODADAS; r++) {
      const rodadaAtual: Record<string, Record<string, Metrica>> = {};
      let faseAtual: string | null = null;

      estado.listener = (id: string, dur: number) => {
        if (!faseAtual) return;
        if (!rodadaAtual[faseAtual]) rodadaAtual[faseAtual] = {};
        if (!rodadaAtual[faseAtual][id]) {
          rodadaAtual[faseAtual][id] = { commits: 0, totalMs: 0, piorCommitMs: 0 };
        }
        const m = rodadaAtual[faseAtual][id];
        m.commits++;
        m.totalMs += dur;
        if (dur > m.piorCommitMs) m.piorCommitMs = dur;
      };

      const onRenderRota: ProfilerOnRenderCallback = (id, _phase, actualDuration) => {
        estado.totalCommits++;
        estado.listener?.(id, actualDuration);
      };

      // Reset dos dados do servidor para a rodada
      posicoesServidor = TIPOS.map((t, i) => posicao(i, t));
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

      // --- Fase A': abertura com 200 ativos ---
      faseAtual = "A_prime";
      const posicoes200 = Array.from({ length: 200 }, (_, i) => posicao(i, TIPOS[i % TIPOS.length]));
      posicoesServidor = posicoes200;
      const qc200 = criarQueryClient();
      const tela200 = render(
        <QueryClientProvider client={qc200}>
          <MemoryRouter initialEntries={["/carteira"]}>
            <Profiler id="Carteira" onRender={onRenderRota}>
              <Carteira />
            </Profiler>
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await assentar();
      tela200.unmount();
      faseAtual = null;


      // Reseta para 12 ativos
      posicoesServidor = TIPOS.map((t, i) => posicao(i, t));

      // --- Fase A: abertura com 12 ativos ---
      faseAtual = "A";
      const queryClient = criarQueryClient();
      const tela = render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={["/carteira"]}>
            <Profiler id="Carteira" onRender={onRenderRota}>
              <Carteira />
            </Profiler>
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await assentar();

      // --- Fase B: trocar aba Geral -> Brasil ---
      faseAtual = "B";
      fireEvent.click(screen.getByRole("button", { name: /^Ações BR/ }));
      await assentar();

      // --- Fase C: "Atualizar" com 1 ativo mudando ---
      faseAtual = "C";
      fireEvent.click(screen.getByRole("button", { name: /Mais opções|⋯/ }));
      fireEvent.click(screen.getByRole("menuitem", { name: /Atualizar cotações/ }));
      await assentar();

      // --- Fase D: abrir "Novo ativo" ---
      faseAtual = "D";
      fireEvent.click(screen.getByRole("button", { name: /Mais opções|⋯/ }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Novo ativo" }));
      await assentar();

      // --- Fase E: 5 teclas na Quantidade ---
      faseAtual = "E";
      const campoQtd = screen.getByLabelText("Quantidade");
      for (const t of ["1", "12", "123", "1234", "12345"]) {
        fireEvent.change(campoQtd, { target: { value: t } });
      }
      await assentar();

      // --- Fase F: fechar "Novo ativo" ---
      faseAtual = "F";
      fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
      await assentar();

      faseAtual = null;
      fireEvent.click(screen.getByRole("button", { name: "TCK01" }));
      await assentar();

      // --- Fase G: abrir "Editar" ---
      faseAtual = "G";

      fireEvent.click(screen.getByRole("button", { name: "Editar TCK01" }));
      await assentar();

      // --- Fase H: fechar "Editar" ---
      faseAtual = "H";
      fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
      await assentar();

      // --- Fase I: abrir "Metas" ---
      faseAtual = "I";
      fireEvent.click(screen.getByRole("button", { name: /Mais opções|⋯/ }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Editar metas" }));
      await assentar();

      // --- Fase J: 5 teclas numa meta ---
      faseAtual = "J";
      const campoMeta = screen.getByLabelText("Meta de Renda Fixa (%)");
      for (const t of ["2", "25", "2", "25", "20"]) {
        fireEvent.change(campoMeta, { target: { value: t } });
      }
      await assentar();

      // --- Fase K: "Salvar metas" ---
      faseAtual = "K";
      fireEvent.click(screen.getByRole("button", { name: "Salvar metas" }));
      await assentar();


      estado.listener = null;
      tela.unmount();

      // Rodada 0 é aquecimento; guardamos as rodadas 1..5
      if (r > 0) {
        historicoRodadas.push(rodadaAtual);
      }
    }

    function consolidarMetrica(fase: string, comp: string): Metrica {
      const ids = [comp];
      const commitsList = historicoRodadas.map((rod) => ids.reduce((acc, id) => acc + (rod[fase]?.[id]?.commits ?? 0), 0));
      const totalMsList = historicoRodadas.map((rod) => ids.reduce((acc, id) => acc + (rod[fase]?.[id]?.totalMs ?? 0), 0));
      const piorMsList = historicoRodadas.map((rod) => ids.reduce((acc, id) => Math.max(acc, rod[fase]?.[id]?.piorCommitMs ?? 0), 0));
      return {
        commits: mediana(commitsList),
        totalMs: Number(mediana(totalMsList).toFixed(1)),
        piorCommitMs: Number(mediana(piorMsList).toFixed(1)),
      };
    }

    // Afirmações SÓ sobre commits, nunca sobre ms
    const mA_Carteira = consolidarMetrica("A", "Carteira");
    const mC_Tabela = consolidarMetrica("C", "TabelaPosicoes");
    const mD_Tabela = consolidarMetrica("D", "TabelaPosicoes");
    const mE_Tabela = consolidarMetrica("E", "TabelaPosicoes");
    const mF_Tabela = consolidarMetrica("F", "TabelaPosicoes");
    const mG_Tabela = consolidarMetrica("G", "TabelaPosicoes");
    const mH_Tabela = consolidarMetrica("H", "TabelaPosicoes");
    const mI_Tabela = consolidarMetrica("I", "TabelaPosicoes");
    const mJ_Tabela = consolidarMetrica("J", "TabelaPosicoes");
    const mK_Tabela = consolidarMetrica("K", "TabelaPosicoes");

    const mD_NovoAtivo = consolidarMetrica("D", "NovoAtivoDialog");
    const mE_NovoAtivo = consolidarMetrica("E", "NovoAtivoDialog");

    expect(mC_Tabela.commits).toBeLessThanOrEqual(1);
    expect(mD_Tabela.commits).toBe(0);
    expect(mE_Tabela.commits).toBe(0);
    expect(mF_Tabela.commits).toBe(0);
    expect(mG_Tabela.commits).toBe(0);
    expect(mH_Tabela.commits).toBe(0);
    expect(mI_Tabela.commits).toBe(0);
    expect(mJ_Tabela.commits).toBe(0);
    expect(mK_Tabela.commits).toBe(0);

    expect(mE_NovoAtivo.commits).toBeLessThanOrEqual(7);
    expect(mD_NovoAtivo.commits).toBeLessThanOrEqual(14);
    expect(mA_Carteira.commits).toBeLessThanOrEqual(5);

    // Grava MEDICAO no arquivo capturas/carteira/medicao-<nome>.txt somente se MEDICAO_NOME estiver definida
    const nodeProcess = (globalThis as unknown as { process?: { env?: Record<string, string | undefined>; cwd?(): string } }).process;
    const nome = nodeProcess?.env?.MEDICAO_NOME;
    if (nome) {
      const { writeFileSync, mkdirSync } = (await import("node:fs" as string)) as {
        writeFileSync(caminho: string, dados: string, codificacao: "utf8"): void;
        mkdirSync(caminho: string, opcoes?: { recursive?: boolean }): void;
      };
      const { resolve } = (await import("node:path" as string)) as {
        resolve(...segmentos: string[]): string;
      };
      const pastaDestino = resolve(nodeProcess?.cwd?.() ?? ".", "docs/capturas/carteira");
      mkdirSync(pastaDestino, { recursive: true });
      const caminhoDestino = resolve(pastaDestino, `medicao-${nome}.txt`);

      const linhasTabela = [
        `# Medição (React Profiler, jsdom) — ${nome}`,
        "",
        "| Interação | Componente | Commits | Total (ms) | Pior commit (ms) |",
        "|---|---|---|---|---|",
        `| A. abertura, 12 ativos | Carteira (rota inteira) | ${mA_Carteira.commits} | ${mA_Carteira.totalMs} | ${mA_Carteira.piorCommitMs} |`,
        `| | TabelaPosicoes | ${consolidarMetrica("A", "TabelaPosicoes").commits} | ${consolidarMetrica("A", "TabelaPosicoes").totalMs} | ${consolidarMetrica("A", "TabelaPosicoes").piorCommitMs} |`,
        `| A'. abertura, 200 ativos | TabelaPosicoes | ${consolidarMetrica("A_prime", "TabelaPosicoes").commits} | ${consolidarMetrica("A_prime", "TabelaPosicoes").totalMs} | ${consolidarMetrica("A_prime", "TabelaPosicoes").piorCommitMs} |`,
        `| B. trocar aba Geral → Brasil (7 linhas) | TabelaPosicoes | ${consolidarMetrica("B", "TabelaPosicoes").commits} | ${consolidarMetrica("B", "TabelaPosicoes").totalMs} | ${consolidarMetrica("B", "TabelaPosicoes").piorCommitMs} |`,
        `| C. "Atualizar" com 1 ativo mudando | Carteira | ${consolidarMetrica("C", "Carteira").commits} | ${consolidarMetrica("C", "Carteira").totalMs} | ${consolidarMetrica("C", "Carteira").piorCommitMs} |`,
        `| | TabelaPosicoes | ${mC_Tabela.commits} | ${mC_Tabela.totalMs} | ${mC_Tabela.piorCommitMs} |`,
        `| D. abrir "Novo ativo" | NovoAtivoDialog | ${mD_NovoAtivo.commits} | ${mD_NovoAtivo.totalMs} | ${mD_NovoAtivo.piorCommitMs} |`,
        `| E. 5 teclas na Quantidade | NovoAtivoDialog | ${mE_NovoAtivo.commits} | ${mE_NovoAtivo.totalMs} | ${mE_NovoAtivo.piorCommitMs} |`,
        `| F. fechar "Novo ativo" | Carteira | ${consolidarMetrica("F", "Carteira").commits} | ${consolidarMetrica("F", "Carteira").totalMs} | ${consolidarMetrica("F", "Carteira").piorCommitMs} |`,
        `| G. abrir "Editar" | EditarAtivoDialog | ${consolidarMetrica("G", "EditarAtivoDialog").commits} | ${consolidarMetrica("G", "EditarAtivoDialog").totalMs} | ${consolidarMetrica("G", "EditarAtivoDialog").piorCommitMs} |`,
        `| H. fechar "Editar" | Carteira | ${consolidarMetrica("H", "Carteira").commits} | ${consolidarMetrica("H", "Carteira").totalMs} | ${consolidarMetrica("H", "Carteira").piorCommitMs} |`,
      ];

      writeFileSync(caminhoDestino, linhasTabela.join("\n") + "\n", "utf8");
    }
  }, 60_000);
});
