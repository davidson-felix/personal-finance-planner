import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DURACAO_TOAST_GRAVADO } from "@/lib/feedback";
import { toast } from "sonner";
import { Configuracoes } from "./Configuracoes";

/*
 * Feedback e desfazer na rota Configurações redesenho Fções-redesenho.md, item 1.3).
 * Exceção E4: comportamentos de UX (desfazer por 5 s, foco, teclado, erro fixo, aviso de 2 s).
 */

const estado = vi.hoisted(() => ({
  ipc: [] as { cmd: string; args?: Record<string, unknown> }[],
  compacto: false,
  falharCompacto: false,
  falharLeitura: false,
  segurarBackup: false,
  resolverBackup: null as (() => void) | null,
  chamadasBackup: 0,
  segurarNotificacoes: false,
  rejeitarNotificacoes: null as ((erro: Error) => void) | null,
}));

vi.mock("sonner", () => {
  const toastFn = vi.fn();
  return {
    toast: Object.assign(toastFn, {
      success: vi.fn(),
      error: vi.fn(),
      dismiss: vi.fn(),
    }),
  };
});

vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setZoom: vi.fn(async () => {}) }) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

vi.mock("@/lib/tauri", async (importarOriginal) => {
  const original = await importarOriginal<typeof import("@/lib/tauri")>();
  const invokeCommand = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    estado.ipc.push({ cmd, args });
    const copia = <T,>(valor: T): T => JSON.parse(JSON.stringify(valor)) as T;
    switch (cmd) {
      case "interface_preferencias_ler":
        if (estado.falharLeitura) throw new Error("banco indisponível");
        return copia({ compacto: estado.compacto, essencial: false });
      case "interface_preferencia_definir":
        if (estado.falharCompacto) throw new Error("falha ao gravar preferência");
        if (args?.preferencia === "compacto" && typeof args?.ligado === "boolean") {
          estado.compacto = args.ligado;
        }
        return undefined;
      case "backup_status":
        return copia({ configurado: true, destino: "D:\\backups", ultimoBackup: new Date().toISOString() });
      case "backup_executar":
        estado.chamadasBackup++;
        if (estado.segurarBackup) {
          return new Promise((resolve) => {
            estado.resolverBackup = () =>
              resolve(copia({ configurado: true, destino: "D:\\backups", ultimoBackup: new Date().toISOString() }));
          });
        }
        return copia({ configurado: true, destino: "D:\\backups", ultimoBackup: new Date().toISOString() });
      case "app_get_root":
        return copia({ root: "C:\\Docs\\Financas", discovered: false, raizAusente: false, dados: "C:\\dados" });
      case "extracao_status":
        return copia({ ok: true, versao: "1.0" });
      case "protecao_status":
        return copia({
          totalCamadas: 8,
          camadasLigadas: 2,
          discoProtegido: { ativo: false, declaradoEm: null },
          pastasSeguras: { ativo: true, ultimaVerificacao: null, alertaSincronizacao: null, pastasAfetadas: [] },
          bancoCifrado: { ativo: false, ativadoEm: null, backupRecenteDisponivel: false, migracaoPendente: false },
          modoPrivacidade: { ativo: true, sempreAbrirOculto: false },
          capturaBloqueada: { ativo: false, naoAplicada: false },
          bloqueioInatividade: { ativo: false, minutos: 15, travarNaBandeja: false },
          backupCifrado: { ultimoTesteEm: null, validoParaBancoCifrado: false },
          resumoIA: { ativo: false, caminhoArquivo: null },
        });
      case "seguranca_read":
        return copia({ ativo: false, minutosAutoTrava: 5 });
      case "senhas_pdf_listar":
        return copia([]);
      case "notificacoes_read":
        return copia({ ligadas: true });
      case "notificacoes_definir":
        if (estado.segurarNotificacoes) {
          return new Promise<void>((_, reject) => {
            estado.rejeitarNotificacoes = reject;
          });
        }
        return undefined;
      case "autostart_ler":
      case "ticker_preferencia_ler":
      case "frase_preferencia_ler":
      case "area_transferencia_config_ler":
        return true;
      case "icon_theme_read":
        return "ouro";
      case "extracao_historica_status":
        return false;
      default:
        return null;
    }
  });
  return { ...original, invokeCommand, invokeProtecao: invokeCommand };
});

const assentar = () => act(() => new Promise<void>((resolver) => setTimeout(resolver, 20)));

function montar() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <MemoryRouter initialEntries={["/configuracoes"]}>
        <Configuracoes />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  estado.ipc = [];
  estado.compacto = false;
  estado.falharCompacto = false;
  estado.falharLeitura = false;
  estado.segurarBackup = false;
  estado.resolverBackup = null;
  estado.chamadasBackup = 0;
  estado.segurarNotificacoes = false;
  estado.rejeitarNotificacoes = null;
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
});

describe("Configurações: feedback e desfazer (E4)", () => {
  it("F1 desligar «Modo compacto» mostra aviso com «Desfazer» por 5 s; Ctrl+Z no prazo volta e grava o valor anterior uma vez só; depois de 5 s, nada", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup();
      estado.compacto = true;
      montar();
      await assentar();

      const nav = screen.getByRole("navigation", { name: "Assuntos" });
      const botaoAparencia = within(nav).getByRole("button", { name: /^Aparência/ });
      await user.click(botaoAparencia);
      await assentar();

      const switchCompacto = screen.getByRole("switch", { name: "Modo compacto" });
      expect(switchCompacto).toHaveAttribute("aria-checked", "true");

      await user.click(switchCompacto);
      await assentar();

      expect(toast.success).toHaveBeenCalledWith(
        expect.stringMatching(/compacto/i),
        expect.objectContaining({
          duration: 5000,
          action: expect.objectContaining({ label: "Desfazer" }),
        }),
      );

      // Ctrl+Z no prazo desfaz e volta a gravar
      fireEvent.keyDown(window, { key: "z", ctrlKey: true });
      await assentar();

      expect(estado.compacto).toBe(true);
      const gravacoes = estado.ipc.filter((c) => c.cmd.includes("definir"));
      expect(gravacoes).toHaveLength(2);

      // Depois de 5 s, nada: novo Ctrl+Z não grava de novo
      act(() => {
        vi.advanceTimersByTime(5000);
      });
      fireEvent.keyDown(window, { key: "z", ctrlKey: true });
      await assentar();

      expect(estado.ipc.filter((c) => c.cmd.includes("definir"))).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("F2 DURACAO_TOAST_GRAVADO === 2000 (D2)", () => {
    expect(DURACAO_TOAST_GRAVADO).toBe(2000);
  });

  it("F3 falha de leitura de uma linha mostra o erro com [Tentar de novo] até a releitura dar certo", async () => {
    const user = userEvent.setup();
    estado.falharLeitura = true;
    montar();
    await assentar();

    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    const botaoAparencia = within(nav).getByRole("button", { name: /^Aparência/ });
    await user.click(botaoAparencia);
    await assentar();

    const botaoTentar = screen.getAllByRole("button", { name: "Tentar de novo" })[0];
    expect(botaoTentar).toBeInTheDocument();
    expect(screen.getAllByText("Não foi possível ler esta configuração.")[0]).toBeInTheDocument();

    estado.falharLeitura = false;
    await user.click(botaoTentar);
    await assentar();

    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
    expect(screen.getByRole("switch", { name: "Modo compacto" })).toBeInTheDocument();
  });

  it("F4 «Fazer backup agora» em voo: aria-disabled=\"true\" e um segundo clique não chama backup_executar de novo", async () => {
    const user = userEvent.setup();
    estado.segurarBackup = true;
    montar();
    await assentar();

    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    const botaoBackupNav = within(nav).getByRole("button", { name: /^Backup/ });
    await user.click(botaoBackupNav);
    await assentar();

    const botaoBackup = screen.getByRole("button", { name: "Fazer backup agora" });
    expect(botaoBackup).not.toHaveAttribute("aria-disabled", "true");

    await user.click(botaoBackup);
    await assentar();

    expect(botaoBackup).toHaveAttribute("aria-disabled", "true");
    expect(estado.chamadasBackup).toBe(1);

    // Segundo clique enquanto em voo não deve disparar nova execução
    await user.click(botaoBackup);
    await assentar();

    expect(estado.chamadasBackup).toBe(1);

    // Libera a requisição
    act(() => {
      estado.resolverBackup?.();
    });
    await assentar();
  });

  it("F5 interruptor muda na hora e volta sozinho se a gravação falhar, com o erro fixo", async () => {
    const user = userEvent.setup();
    estado.compacto = false;
    estado.falharCompacto = true;
    montar();
    await assentar();

    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    const botaoAparencia = within(nav).getByRole("button", { name: /^Aparência/ });
    await user.click(botaoAparencia);
    await assentar();

    const switchCompacto = screen.getByRole("switch", { name: "Modo compacto" });
    expect(switchCompacto).toHaveAttribute("aria-checked", "false");

    await user.click(switchCompacto);
    // Muda na hora (otimista)
    expect(switchCompacto).toHaveAttribute("aria-checked", "true");

    await assentar();

    // Falha faz voltar sozinho ao valor original
    expect(switchCompacto).toHaveAttribute("aria-checked", "false");
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringMatching(/não foi possível salvar a preferência|falha/i),
      expect.objectContaining({
        duration: Infinity,
      }),
    );
  });

  it("INT-CFG-C7: «Avisar contas vencendo» muda na hora antes da resposta do IPC e reverte em caso de erro", async () => {
    const user = userEvent.setup();
    estado.segurarNotificacoes = true;
    montar();
    await assentar();

    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    await user.click(within(nav).getByRole("button", { name: /^Avisos e atalhos/ }));
    await assentar();

    const switchNotif = screen.getByRole("switch", { name: "Avisar contas vencendo" });
    expect(switchNotif).toHaveAttribute("aria-checked", "true");

    fireEvent.click(switchNotif);
    // Mudança otimista imediata antes do IPC responder
    expect(switchNotif).toHaveAttribute("aria-checked", "false");
    await assentar();
    expect(switchNotif).toHaveAttribute("aria-checked", "false");

    act(() => {
      estado.rejeitarNotificacoes?.(new Error("erro ao gravar notificações"));
    });
    await assentar();

    expect(switchNotif).toHaveAttribute("aria-checked", "true");
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringMatching(/não foi possível salvar a preferência/i),
      expect.objectContaining({ duration: Infinity }),
    );
  });
});
