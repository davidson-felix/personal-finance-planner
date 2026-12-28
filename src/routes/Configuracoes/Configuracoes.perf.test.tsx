import { memo, Profiler, type ProfilerOnRenderCallback } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { criarQueryClient } from "@/lib/queryClient";
import { SECAO_SENHAS_PDF } from "./ancoras";
import { Configuracoes } from "./Configuracoes";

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

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ setZoom: vi.fn(async () => {}) }),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("./SecaoSenhasPdf", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./SecaoSenhasPdf")>();
  return { ...mod, SecaoSenhasPdf: perfilar("SecaoSenhasPdf", mod.SecaoSenhasPdf) };
});

vi.mock("./FaixaSaude", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./FaixaSaude")>();
  return { ...mod, FaixaSaude: perfilar("FaixaSaude", mod.FaixaSaude) };
});

vi.mock("./SecaoBackup", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./SecaoBackup")>();
  return { ...mod, SecaoBackup: perfilar("SecaoBackup", mod.SecaoBackup) };
});

vi.mock("./SecaoBloqueio", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./SecaoBloqueio")>();
  return { ...mod, SecaoBloqueio: perfilar("SecaoBloqueio", mod.SecaoBloqueio) };
});

vi.mock("./SecaoProtecao", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./SecaoProtecao")>();
  return { ...mod, SecaoProtecao: perfilar("SecaoProtecao", mod.SecaoProtecao) };
});

vi.mock("./SecaoSistema", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./SecaoSistema")>();
  return { ...mod, SecaoSistema: perfilar("SecaoSistema", mod.SecaoSistema) };
});

let compactoValor = false;

vi.mock("@/lib/tauri", () => {
  const invokeCommand = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    estado.totalIpc++;
    const copia = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
    switch (cmd) {
      case "app_get_root":
        return copia({ root: "C:\\Docs\\Financas", discovered: false, raizAusente: false, dados: "C:\\dados" });
      case "backup_status":
        return copia({ configurado: true, destino: "D:\\backups", ultimoBackup: "2026-10-31T08:12:00Z" });
      case "backup_executar":
      case "backup_testar":
        return copia({ ok: true });
      case "extracao_status":
        return copia({ ok: true, versao: "1.0", senhaPdfFalta: false });
      case "seguranca_read":
        return copia({
          ativo: false,
          minutosAutoTrava: 5,
          recuperacaoAtiva: false,
          limiteAtivo: true,
          exportarPedePin: true,
        });
      case "senhas_pdf_listar":
        return copia([
          { id: "e0", rotulo: "Claro", padrao: "claro" },
          { id: "e1", rotulo: "Vivo", padrao: "vivo" },
          { id: "e2", rotulo: "Nubank", padrao: "nubank" },
        ]);
      case "senhas_pdf_salvar":
        return copia({ reprocessados: 0 });
      case "interface_preferencias_ler":
        return copia({ compacto: compactoValor, essencial: false });
      case "interface_preferencia_definir":
        if (args?.preferencia === "compacto" && typeof args?.ligado === "boolean") {
          compactoValor = args.ligado;
        }
        return copia({ ok: true });
      case "autostart_ler":
      case "autostart_definir":
      case "ticker_preferencia_ler":
      case "ticker_preferencia_definir":
      case "frase_preferencia_ler":
      case "frase_preferencia_definir":
      case "area_transferencia_config_ler":
      case "area_transferencia_config_definir":
        return true;
      case "notificacoes_read":
        return copia({ ligadas: true });
      case "notificacoes_definir":
        return true;
      case "icon_theme_read":
        return "monogram";
      case "icon_theme_set":
        return true;
      case "extracao_historica_status":
        return false;
      case "copias_claras_listar":
        return [];
      case "banco_cifrado_status":
        return copia({ ativo: true, migracaoPendente: false });
      case "protecao_status":
        return copia({
          totalCamadas: 7,
          camadasLigadas: 6,
          discoProtegido: { ativo: true, declaradoEm: "2026-10-01T00:00:00Z" },
          pastasSeguras: {
            ativo: true,
            ultimaVerificacao: "2026-10-31T08:00:00Z",
            alertaSincronizacao: null,
            pastasAfetadas: [],
          },
          bancoCifrado: {
            ativo: true,
            ativadoEm: "2026-10-01T00:00:00Z",
            backupRecenteDisponivel: true,
            migracaoPendente: false,
          },
          modoPrivacidade: { ativo: false, sempreAbrirOculto: false },
          capturaBloqueada: { ativo: false, naoAplicada: false },
          bloqueioInatividade: { ativo: true, minutos: 5, travarNaBandeja: false },
          backupCifrado: { ultimoTesteEm: "2026-10-25T08:00:00Z", validoParaBancoCifrado: true },
          resumoIA: { ativo: false, caminhoArquivo: null },
        });
      default:
        return null;
    }
  });

  return {
    comoErroDeProtecao: (erro: unknown) => String(erro),
    invokeCommand,
    invokeProtecao: invokeCommand,
  };
});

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

describe("Configuracoes.perf — medição de render do menu de assuntos", () => {
  it("mede commits e durações nas interações A a G (1 aquecimento + 5 rodadas)", async () => {
    const RODADAS = 5;
    const historicoRodadas: Record<string, Record<string, Metrica>>[] = [];

    for (let r = 0; r <= RODADAS; r++) {
      compactoValor = false;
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

      // --- Fase A: abertura a frio (assunto Arquivos e PDFs) ---
      faseAtual = "A";
      const qc = criarQueryClient();
      const tela = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={[{ pathname: "/configuracoes", state: { secao: SECAO_SENHAS_PDF } }]}>
            <Profiler id="Configuracoes" onRender={onRenderRota}>
              <Configuracoes />
            </Profiler>
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await assentar();

      // --- Fase B: abrir Proteção e PIN (frio) ---
      faseAtual = "B";
      fireEvent.click(screen.getByRole("button", { name: /^Proteção e PIN/ }));
      await assentar();

      // --- Fase C: abrir Aparência (frio) ---
      faseAtual = "C";
      fireEvent.click(screen.getByRole("button", { name: /^Aparência/ }));
      await assentar();

      // --- Fase D: ligar Modo compacto ---
      faseAtual = "D";
      fireEvent.click(screen.getByRole("switch", { name: /Modo compacto/ }));
      await assentar();

      // --- Fase E: voltar a Arquivos (cache quente) ---
      faseAtual = "E";
      fireEvent.click(screen.getByRole("button", { name: /^Arquivos e PDFs/ }));
      await assentar();

      // Preparo para Fase F: abrir lista de senhas e formulário de novo emissor
      fireEvent.click(screen.getByRole("button", { name: /Ver senhas|Salvar senha/ }));
      await assentar();
      fireEvent.click(screen.getByRole("button", { name: /Adicionar emissor/ }));
      await assentar();
      const campoEmissor = screen.getByLabelText("Emissor");

      // --- Fase F: 5 teclas em Emissor ---
      faseAtual = "F";
      for (const char of ["C", "l", "a", "r", "o"]) {
        fireEvent.change(campoEmissor, { target: { value: (campoEmissor as HTMLInputElement).value + char } });
      }
      await assentar();

      // --- Fase G: voltar a Segurança / Proteção e PIN (cache quente) ---
      faseAtual = "G";
      fireEvent.click(screen.getByRole("button", { name: /^Proteção e PIN/ }));
      await assentar();

      faseAtual = null;
      estado.listener = null;
      tela.unmount();

      if (r > 0) {
        historicoRodadas.push(rodadaAtual);
      }
    }

    function consolidarMetrica(fase: string, id: string): Metrica {
      const commitsList = historicoRodadas.map((rd) => rd[fase]?.[id]?.commits ?? 0);
      const totalMsList = historicoRodadas.map((rd) => rd[fase]?.[id]?.totalMs ?? 0);
      const piorMsList = historicoRodadas.map((rd) => rd[fase]?.[id]?.piorCommitMs ?? 0);
      return {
        commits: mediana(commitsList),
        totalMs: Number(mediana(totalMsList).toFixed(1)),
        piorCommitMs: Number(mediana(piorMsList).toFixed(1)),
      };
    }

    const mA_Config = consolidarMetrica("A", "Configuracoes");
    const mA_Senhas = consolidarMetrica("A", "SecaoSenhasPdf");
    const mA_Faixa = consolidarMetrica("A", "FaixaSaude");
    const mA_Backup = consolidarMetrica("A", "SecaoBackup");

    const mB_Config = consolidarMetrica("B", "Configuracoes");
    const mB_Bloqueio = consolidarMetrica("B", "SecaoBloqueio");
    const mB_Protecao = consolidarMetrica("B", "SecaoProtecao");

    const mC_Config = consolidarMetrica("C", "Configuracoes");
    const mC_Sistema = consolidarMetrica("C", "SecaoSistema");

    const mD_Sistema = consolidarMetrica("D", "SecaoSistema");

    const mE_Config = consolidarMetrica("E", "Configuracoes");

    const mF_Senhas = consolidarMetrica("F", "SecaoSenhasPdf");

    const mG_Config = consolidarMetrica("G", "Configuracoes");
    const mG_Bloqueio = consolidarMetrica("G", "SecaoBloqueio");

    // Afirmações sobre commits
    expect(mA_Config.commits).toBeLessThanOrEqual(5);
    expect(mB_Config.commits).toBeLessThanOrEqual(5);
    expect(mC_Config.commits).toBeLessThanOrEqual(5);
    expect(mD_Sistema.commits).toBe(1);
    expect(mE_Config.commits).toBeLessThanOrEqual(5);
    expect(mF_Senhas.commits).toBe(5);
    expect(mG_Config.commits).toBeLessThanOrEqual(3);

    const nodeProcess = (globalThis as unknown as { process?: { env?: Record<string, string | undefined>; cwd?(): string } }).process;

    // Em CI (CPU compartilhada), mede só commits (mesmo padrão de Carteira.perf.test.tsx);
    // localmente mantém o orçamento < 16 ms ativo.
    if (!nodeProcess?.env?.CI) {
      expect(mA_Config.totalMs).toBeLessThan(16);
      expect(mB_Config.totalMs).toBeLessThan(16);
      expect(mC_Config.totalMs).toBeLessThan(16);
      expect(mD_Sistema.totalMs).toBeLessThan(16);
      expect(mE_Config.totalMs).toBeLessThan(16);
      expect(mF_Senhas.totalMs).toBeLessThan(16);
      expect(mG_Config.totalMs).toBeLessThan(16);
    }

    // Grava MEDICAO no arquivo<nome>.txt se MEDICAO_NOME estiver definida
    const nome = nodeProcess?.env?.MEDICAO_NOME;
    if (nome) {
      const { writeFileSync, mkdirSync } = (await import("node:fs" as string)) as {
        writeFileSync(caminho: string, dados: string, codificacao: "utf8"): void;
        mkdirSync(caminho: string, opcoes?: { recursive?: boolean }): void;
      };
      const { resolve } = (await import("node:path" as string)) as {
        resolve(...segmentos: string[]): string;
      };
      const pastaDestino = resolve(nodeProcess?.cwd?.() ?? ".", "docs/capturas/configuracoes-redesenho");
      mkdirSync(pastaDestino, { recursive: true });
      const caminhoDestino = resolve(pastaDestino, `medicao-${nome}.txt`);

      const linhasTabela = [
        `# Medição (React Profiler, jsdom) — ${nome}`,
        "",
        "| Interação | Componente | Commits | Total (ms) | Pior commit (ms) |",
        "|---|---|---|---|---|",
        `| A. abertura a frio (aba Arquivos) | Configuracoes (rota) | ${mA_Config.commits} | ${mA_Config.totalMs} | ${mA_Config.piorCommitMs} |`,
        `| | SecaoSenhasPdf | ${mA_Senhas.commits} | ${mA_Senhas.totalMs} | ${mA_Senhas.piorCommitMs} |`,
        `| | FaixaSaude | ${mA_Faixa.commits} | ${mA_Faixa.totalMs} | ${mA_Faixa.piorCommitMs} |`,
        `| | SecaoBackup | ${mA_Backup.commits} | ${mA_Backup.totalMs} | ${mA_Backup.piorCommitMs} |`,
        `| B. abrir Segurança e avisos (frio) | Configuracoes | ${mB_Config.commits} | ${mB_Config.totalMs} | ${mB_Config.piorCommitMs} |`,
        `| | SecaoBloqueio | ${mB_Bloqueio.commits} | ${mB_Bloqueio.totalMs} | ${mB_Bloqueio.piorCommitMs} |`,
        `| | SecaoProtecao | ${mB_Protecao.commits} | ${mB_Protecao.totalMs} | ${mB_Protecao.piorCommitMs} |`,
        `| C. abrir Interface (frio) | Configuracoes | ${mC_Config.commits} | ${mC_Config.totalMs} | ${mC_Config.piorCommitMs} |`,
        `| | SecaoSistema | ${mC_Sistema.commits} | ${mC_Sistema.totalMs} | ${mC_Sistema.piorCommitMs} |`,
        `| D. ligar Modo compacto | SecaoSistema | ${mD_Sistema.commits} | ${mD_Sistema.totalMs} | ${mD_Sistema.piorCommitMs} |`,
        `| E. voltar a Arquivos (cache quente) | Configuracoes | ${mE_Config.commits} | ${mE_Config.totalMs} | ${mE_Config.piorCommitMs} |`,
        `| F. 5 teclas em Emissor | SecaoSenhasPdf | ${mF_Senhas.commits} | ${mF_Senhas.totalMs} | ${mF_Senhas.piorCommitMs} |`,
        `| G. voltar a Segurança (cache quente) | Configuracoes | ${mG_Config.commits} | ${mG_Config.totalMs} | ${mG_Config.piorCommitMs} |`,
        `| | SecaoBloqueio | ${mG_Bloqueio.commits} | ${mG_Bloqueio.totalMs} | ${mG_Bloqueio.piorCommitMs} |`,
      ];

      writeFileSync(caminhoDestino, linhasTabela.join("\n") + "\n", "utf8");
    }
  }, 60_000);
});
