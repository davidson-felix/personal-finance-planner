import { memo, StrictMode, type ComponentType } from "react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { criarQueryClient } from "@/lib/queryClient";
import { redefinirVarreduraParaTestes, useEscutaExtracaoHistorica } from "@/hooks/useHistorico";
import { Configuracoes } from "./Configuracoes";

/*
 * Orçamento de renders da rota Configurações redesenho Fções-redesenho.md, item 2.12).
 * Verificação sobre o menu de assuntos: 1 render por interruptor/tema/zoom, 0 re-renders na faixa ao trocar de assunto.
 */

const medida = vi.hoisted(() => ({
  campos: 0,
  linhas: 0,
  switches: 0,
  faixa: 0,
  ipc: [] as string[],
  eventos: {} as Record<string, (evento: { payload: unknown }) => void>,
  ultimoBackup: null as string | null,
}));

/** Wrapper contador que preserva o `memo` do original: sem isso ele contaria o render do pai. */
function ehMemo(componente: unknown): boolean {
  return (
    typeof componente === "object" &&
    componente !== null &&
    (componente as { $$typeof?: symbol }).$$typeof === Symbol.for("react.memo")
  );
}

function contador<P extends object>(Original: ComponentType<P>, somar: () => void): ComponentType<P> {
  function Contado(props: P) {
    somar();
    return <Original {...props} />;
  }
  return ehMemo(Original) ? memo(Contado) : Contado;
}

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setZoom: vi.fn(async () => {}) }) }));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((nome: string, aoOuvir: (evento: { payload: unknown }) => void) => {
    medida.eventos[nome] = aoOuvir;
    return Promise.resolve(() => {});
  }),
}));

vi.mock("@/lib/tauri", () => {
  const STATUS_PROTECAO_TESTE = {
    totalCamadas: 8,
    camadasLigadas: 0,
    discoProtegido: { ativo: false, declaradoEm: null },
    pastasSeguras: { ativo: false, ultimaVerificacao: null, alertaSincronizacao: null, pastasAfetadas: [] },
    bancoCifrado: { ativo: false, ativadoEm: null, backupRecenteDisponivel: false, migracaoPendente: false },
    modoPrivacidade: { ativo: false, sempreAbrirOculto: false },
    capturaBloqueada: { ativo: false, naoAplicada: false },
    bloqueioInatividade: { ativo: false, minutos: 15, travarNaBandeja: false },
    backupCifrado: { ultimoTesteEm: null, validoParaBancoCifrado: false },
    resumoIA: { ativo: false, caminhoArquivo: null },
  };

  const invokeCmd = vi.fn(async (cmd: string) => {
    medida.ipc.push(cmd);
    // Cópia a cada chamada, como o IPC real: objetos novos com o mesmo conteúdo.
    const copia = <T,>(valor: T): T => JSON.parse(JSON.stringify(valor)) as T;
    switch (cmd) {
      case "app_get_root":
        return copia({ root: "C:\\Docs\\Financas", discovered: false, raizAusente: false, dados: "C:\\dados" });
      case "backup_status":
        return copia({ configurado: true, destino: "D:\\backups", ultimoBackup: medida.ultimoBackup });
      case "backup_executar":
        return new Promise(() => {}); // fica em andamento até o fim do teste
      case "extracao_status":
        return copia({ ok: true, versao: "1.0" });
      case "seguranca_read":
        return copia({ ativo: false, minutosAutoTrava: 5 });
      case "protecao_status":
        return copia(STATUS_PROTECAO_TESTE);
      case "senhas_pdf_listar":
        return copia(Array.from({ length: 4 }, (_, i) => ({ id: `e${i}`, rotulo: `Emissor ${i}`, padrao: `em${i}` })));
      case "interface_preferencias_ler":
        return copia({ compacto: false, essencial: false });
      case "autostart_ler":
      case "ticker_preferencia_ler":
      case "frase_preferencia_ler":
      case "area_transferencia_config_ler":
        return true;
      case "notificacoes_read":
        return copia({ ligadas: true });
      case "icon_theme_read":
        return "monogram";
      case "extracao_historica_status":
        return false;
      default:
        return null;
    }
  });

  return {
    invokeCommand: invokeCmd,
    invokeProtecao: invokeCmd,
  };
});

vi.mock("./SecaoConfig", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./SecaoConfig")>();
  return {
    ...mod,
    CampoTexto: contador(mod.CampoTexto, () => medida.campos++),
    LinhaConfig: contador(mod.LinhaConfig, () => medida.linhas++),
  };
});

vi.mock("@/components/ui/switch", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/components/ui/switch")>();
  return { ...mod, Switch: contador(mod.Switch, () => medida.switches++) };
});

vi.mock("./FaixaSaude", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./FaixaSaude")>();
  return { ...mod, FaixaSaude: contador(mod.FaixaSaude, () => medida.faixa++) };
});

const assentar = () => act(() => new Promise<void>((resolver) => setTimeout(resolver, 20)));

function Escuta() {
  useEscutaExtracaoHistorica();
  return null;
}

function montar(entrada: string | { pathname: string; state: unknown } = "/configuracoes"): QueryClient {
  const queryClient = criarQueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[entrada]}>
        <Escuta />
        <Configuracoes />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return queryClient;
}

function zerar() {
  medida.campos = 0;
  medida.linhas = 0;
  medida.switches = 0;
  medida.faixa = 0;
  medida.ipc = [];
}

const NOMES_ASSUNTOS: Record<string, string> = {
  "Segurança e avisos": "Proteção e PIN",
  "Interface": "Aparência",
  "Arquivos e dados": "Arquivos e PDFs",
  "Avisos e atalhos": "Avisos e atalhos",
  "Backup": "Backup",
};

async function abrirAba(nome: string) {
  const nomeReal = NOMES_ASSUNTOS[nome] ?? nome;
  const nav = screen.getByRole("navigation", { name: "Assuntos" });
  fireEvent.click(within(nav).getByRole("button", { name: new RegExp(`^${nomeReal}`) }));
  await assentar();
}

describe("Configurações: orçamento de renders", () => {
  beforeEach(() => {
    redefinirVarreduraParaTestes();
    medida.ultimoBackup = new Date().toISOString();
    medida.eventos = {};
    Element.prototype.scrollIntoView = vi.fn();
    zerar();
  });

  it("R1: abertura a frio faz exatamente os 5 IPC do assunto Proteção e PIN", async () => {
    montar();
    await assentar();
    expect([...medida.ipc].sort()).toEqual(
      ["backup_status", "extracao_historica_status", "extracao_status", "protecao_status", "seguranca_read"],
    );
  });

  it("R2: voltar a Arquivos com cache quente não faz IPC", async () => {
    montar();
    await assentar();
    await abrirAba("Arquivos e dados");
    await abrirAba("Segurança e avisos");
    await abrirAba("Interface");
    zerar();
    await abrirAba("Arquivos e dados");
    expect(medida.ipc).toEqual([]);
  });

  it("R3: progresso da varredura com ela já rodando não re-renderiza nenhuma linha", async () => {
    montar();
    await assentar();
    await abrirAba("Arquivos e dados");
    const btnMais = screen.queryByRole("button", { name: /^Mais opções/ });
    if (btnMais) fireEvent.click(btnMais);
    await assentar();
    const progresso = (i: number) =>
      act(() =>
        medida.eventos["historico:progresso"]({
          payload: { processados: i, total: 50, valorEncontradoCentavos: 0, arquivo: `f${i}.pdf` },
        }),
      );
    progresso(1);
    await assentar();
    zerar();
    for (let i = 2; i <= 11; i++) progresso(i);
    await assentar();
    expect(medida.linhas).toBe(0);
    expect(screen.getByText("11/50 faturas processadas")).toBeInTheDocument();
  });

  it("R4: ligar Modo compacto marca só ele", async () => {
    montar();
    await assentar();
    await abrirAba("Interface");
    fireEvent.click(screen.getByRole("switch", { name: /Modo compacto/ }));
    await assentar();
    expect(screen.getByRole("switch", { name: /Modo compacto/ })).toBeChecked();
    expect(screen.getByRole("switch", { name: /Só o essencial/ })).not.toBeChecked();
  });

  it("R5: 5 teclas em Emissor re-renderizam só o campo digitado", async () => {
    montar();
    await assentar();
    await abrirAba("Arquivos e dados");
    const btnVer = screen.queryByRole("button", { name: /Salvar senha|Ver senhas/ });
    if (btnVer) fireEvent.click(btnVer);
    await assentar();
    fireEvent.click(screen.getByRole("button", { name: /Adicionar emissor/ }));
    await assentar();
    zerar();
    const campo = screen.getByLabelText("Emissor");
    for (const valor of ["C", "Cl", "Cla", "Clar", "Claro"]) fireEvent.change(campo, { target: { value: valor } });
    await assentar();
    expect(medida.campos).toBe(5);
    expect(campo).toHaveValue("Claro");
  });

  it("R6: 5 teclas na senha do bloqueio re-renderizam só o campo digitado", async () => {
    montar();
    await assentar();
    await abrirAba("Segurança e avisos");
    fireEvent.click(screen.getByRole("button", { name: "Definir senha…" }));
    await assentar();
    zerar();
    const campo = screen.getByLabelText("Senha");
    for (let i = 1; i <= 5; i++) fireEvent.change(campo, { target: { value: "a".repeat(i) } });
    await assentar();
    expect(medida.campos).toBe(5);
  });

  it("R7: trocar de aba não re-renderiza a faixa de saúde", async () => {
    montar();
    await assentar();
    zerar();
    await abrirAba("Segurança e avisos");
    await abrirAba("Interface");
    await abrirAba("Arquivos e dados");
    expect(medida.faixa).toBe(0);
  });

  it("R8: com backup em andamento, o botão trava e não dispara outro", async () => {
    medida.ultimoBackup = null;
    montar();
    await assentar();
    await abrirAba("Backup");
    zerar();
    const botao = screen.getByRole("button", { name: "Fazer backup agora" });
    fireEvent.click(botao);
    await assentar();
    expect(botao).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(botao);
    await assentar();
    expect(medida.ipc.filter((cmd) => cmd === "backup_executar")).toHaveLength(1);
  });

  it("R9: ligar um interruptor não re-renderiza os vizinhos", async () => {
    montar();
    await assentar();
    await abrirAba("Interface");
    zerar();
    fireEvent.click(screen.getByRole("switch", { name: /Modo compacto/ }));
    await assentar();
    expect(medida.switches).toBe(1);
    await abrirAba("Avisos e atalhos");
    zerar();
    fireEvent.click(screen.getByRole("switch", { name: /Frase/ }));
    await assentar();
    expect(medida.switches).toBe(1);
  });

  it("R10: preferência escrita só pelo app não revalida por tempo", async () => {
    const queryClient = montar();
    await assentar();
    await abrirAba("Arquivos e dados");
    await abrirAba("Segurança e avisos");
    const seisMinutosAtras = Date.now() - 6 * 60_000;
    for (const consulta of queryClient.getQueryCache().getAll()) consulta.setState({ dataUpdatedAt: seisMinutosAtras });
    zerar();
    await abrirAba("Arquivos e dados");
    expect(medida.ipc).toEqual(["app_get_root"]);
    zerar();
    await abrirAba("Segurança e avisos");
    expect(medida.ipc).toEqual([]);
  });

  it("R11: a âncora vinda do Extrato rola uma vez só, mesmo trocando de aba", async () => {
    montar({ pathname: "/configuracoes", state: { secao: "senhas-pdf" } });
    await assentar();
    await abrirAba("Interface");
    await abrirAba("Arquivos e dados");
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("R12: trocar o tema do ícone faz 1 IPC de escrita, nenhuma leitura e não toca nos interruptores", async () => {
    montar();
    await assentar();
    await abrirAba("Interface");
    zerar();
    const select = screen.queryByRole("combobox", { name: /Ícone do app/ });
    if (select) {
      fireEvent.change(select, { target: { value: "ouro" } });
      await assentar();
      expect(medida.ipc).toEqual(["set_app_icon_theme"]);
      expect(select).toHaveValue("ouro");
      expect(medida.linhas).toBe(1);
      expect(medida.switches).toBe(0);
    } else {
      fireEvent.click(screen.getByRole("button", { name: /Escudo & Casa/ }));
      await assentar();
      expect(medida.ipc).toEqual(["set_app_icon_theme"]);
      expect(screen.getByRole("button", { name: /Escudo & Casa/ })).toHaveAttribute("aria-pressed", "true");
      expect(medida.linhas).toBe(1);
      expect(medida.switches).toBe(0);
    }
  });

  it("R13: um degrau de zoom re-renderiza só a linha do zoom", async () => {
    montar();
    await assentar();
    await abrirAba("Interface");
    zerar();
    fireEvent.click(screen.getByRole("button", { name: "Aumentar zoom" }));
    await assentar();
    expect(screen.getByText("110%")).toBeInTheDocument();
    expect(medida.ipc).toEqual([]);
    expect(medida.linhas).toBe(1);
    expect(medida.switches).toBe(0);
    // O zoom é estado de módulo: devolve a 100% para não vazar para outros testes.
    fireEvent.click(screen.getByRole("button", { name: "Redefinir" }));
  });

  it("INT-CFG-C2: sob StrictMode, cliques síncronos de assunto e ação na FaixaSaude preservam foco no título alvo com 0 re-renders extras da faixa", async () => {
    const queryClient = criarQueryClient();
    render(
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={["/configuracoes"]}>
            <Escuta />
            <Configuracoes />
          </MemoryRouter>
        </QueryClientProvider>
      </StrictMode>,
    );
    await assentar();
    zerar();

    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    const btnBackup = within(nav).getByRole("button", { name: /^Backup/ });
    const btnProtecao = within(nav).getByRole("button", { name: /^Proteção e PIN/ });

    // Cliques síncronos no mesmo tick antes do commit: assuntoAtivoRef não pode ficar desatualizado
    act(() => {
      btnBackup.click();
      btnProtecao.click();
    });
    await assentar();

    const tituloProtecao = screen.getByRole("heading", { level: 2, name: "Proteção e PIN" });
    expect(tituloProtecao).toBeInTheDocument();
    expect(document.activeElement).toBe(tituloProtecao);
    expect(medida.faixa).toBe(0);

    // Clicar no botão da FaixaSaude foca o alvo sem re-renderizar a faixa
    fireEvent.click(screen.getByRole("button", { name: "Ligar PIN" }));
    await assentar();
    expect(medida.faixa).toBe(0);
  });
});
