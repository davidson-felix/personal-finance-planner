import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createEvent, act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { focado, tab } from "@/test/tabular";
import userEvent from "@testing-library/user-event";
import { SECAO_SENHAS_PDF } from "./ancoras";
import { Configuracoes } from "./Configuracoes";

/*
 * Teclado e microfeedback da aba Configuraçõesções.md).
 * Sem atalhos: Tab/Shift+Tab, Enter (clique/submit nativos), Esc nos formulários inline.
 */

const estado = vi.hoisted(() => ({
  ipc: [] as string[],
  ultimoBackup: null as string | null,
  bloqueioAtivo: false,
  emissores: [] as { id: string; rotulo: string; padrao: string }[],
  falharNotificacoes: false,
  /** Comandos que ficam pendurados até o teste soltar. */
  pendentes: {} as Record<string, () => void>,
}));

const { avisarMock } = vi.hoisted(() => ({ avisarMock: vi.fn() }));
vi.mock("@/lib/feedback", () => ({ avisarGravado: avisarMock, DURACAO_TOAST_GRAVADO: 2000 }));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: (msg: string) => avisarMock(msg), error: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setZoom: vi.fn(async () => {}) }) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

/** Resposta que só chega quando o teste chama `estado.pendentes[cmd]()`. */
function segurar<T>(cmd: string, valor: () => T): Promise<T> {
  return new Promise((resolver) => {
    estado.pendentes[cmd] = () => resolver(valor());
  });
}

/** Status mínimo da Proteção: 2 de 8 ligadas, travamento desligado. */
const PROTECAO_STATUS = {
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
};

vi.mock("@/lib/tauri", async (importarOriginal) => {
  const original = await importarOriginal<typeof import("@/lib/tauri")>();
  const invokeCommand = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    estado.ipc.push(cmd);
    switch (cmd) {
      case "app_get_root":
        return { root: "C:\\Docs\\Financas", discovered: false, raizAusente: false, dados: "C:\\dados" };
      case "backup_status":
        return { configurado: true, destino: "D:\\backups", ultimoBackup: estado.ultimoBackup };
      case "backup_executar":
        return segurar(cmd, () => {
          estado.ultimoBackup = new Date().toISOString();
          return { configurado: true, destino: "D:\\backups", ultimoBackup: estado.ultimoBackup };
        });
      case "dados_exportar_csv":
        return segurar(cmd, () => ({ cancelado: false, arquivos: 3, pasta: "C:\\export" }));
      case "extracao_status":
        return { ok: true, versao: "1.0" };
      case "protecao_status":
        return PROTECAO_STATUS;
      case "seguranca_read":
        return { ativo: estado.bloqueioAtivo, minutosAutoTrava: 5 };
      case "seguranca_definir":
        estado.bloqueioAtivo = true;
        return undefined;
      case "senhas_pdf_listar":
        return estado.emissores.map((emissor) => ({ ...emissor }));
      case "senhas_pdf_remover":
        estado.emissores = estado.emissores.filter((emissor) => emissor.id !== args?.id);
        return undefined;
      case "notificacoes_read":
        if (estado.falharNotificacoes) throw new Error("banco indisponível");
        return { ligadas: true };
      case "notificacoes_definir":
        return segurar(cmd, () => undefined);
      case "interface_preferencias_ler":
        return { compacto: false, essencial: false };
      case "autostart_ler":
      case "ticker_preferencia_ler":
      case "frase_preferencia_ler":
        return true;
      case "icon_theme_read":
        return "ouro";
      case "extracao_historica_status":
        return false;
      case "protecao_copias_claras_listar":
        return {
          totalArquivos: 5,
          totalBytes: 1024,
          diarios: { quantidade: 5, tamanhoBytes: 1024 },
          preMigracao: { quantidade: 0, tamanhoBytes: 0 },
          preRestauracao: { quantidade: 0, tamanhoBytes: 0 },
        };
      default:
        return null;
    }
  });
  return { ...original, invokeCommand, invokeProtecao: invokeCommand };
});

const assentar = () => act(() => new Promise<void>((resolver) => setTimeout(resolver, 20)));

function montar(entrada: string | { pathname: string; state?: unknown } = "/configuracoes") {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <MemoryRouter initialEntries={[entrada]}>
        <Configuracoes />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function esc() {
  fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
}

/** Enter num campo de formulário = submit nativo. */
function enterNoCampo() {
  const campo = document.activeElement as HTMLInputElement;
  fireEvent.submit(campo.form as HTMLFormElement);
}

beforeEach(() => {
  estado.ipc = [];
  estado.ultimoBackup = new Date().toISOString();
  estado.bloqueioAtivo = false;
  estado.emissores = [];
  estado.falharNotificacoes = false;
  estado.pendentes = {};
  avisarMock.mockReset();
  Element.prototype.scrollIntoView = vi.fn();
});

describe("Configurações: teclado e microfeedback", () => {
  it("T1: Tab e Shift+Tab seguem Topo Zen (ação pendente) → menu de assuntos → painel", async () => {
    estado.ultimoBackup = null;
    montar();
    await assentar();

    tab();
    expect(focado()).toBe("Ligar PIN");
    tab();
    expect(focado()).toContain("Proteção e PIN");
    tab();
    expect(focado()).toContain("Backup");
    tab(true);
    expect(focado()).toContain("Proteção e PIN");
    tab(true);
    expect(focado()).toBe("Ligar PIN");
    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    expect(within(nav).getAllByRole("button").filter((b) => b.getAttribute("aria-current") === "true")).toHaveLength(1);
  });

  it("T2: o botão de ação do Topo Zen aciona a seção e leva o foco ao título", async () => {
    montar();
    await assentar();

    fireEvent.click(screen.getByRole("button", { name: "Ligar PIN" }));
    await assentar();

    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    expect(within(nav).getByRole("button", { name: /^Proteção e PIN/ })).toHaveAttribute("aria-current", "true");
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: "Proteção e PIN" }));
  });

  it("T3: Adicionar emissor — Enter com campo vazio leva ao próximo campo; Esc fecha e devolve o foco", async () => {
    montar();
    await assentar();

    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    fireEvent.click(within(nav).getByRole("button", { name: /^Arquivos e PDFs/ }));
    await assentar();

    const btnVer = screen.queryByRole("button", { name: /Salvar senha|Ver senhas/ });
    if (btnVer) {
      fireEvent.click(btnVer);
      await assentar();
    }

    expect(screen.getByText("Nenhuma senha salva")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Adicionar emissor" }));
    expect(document.activeElement).toBe(screen.getByLabelText("Emissor"));

    fireEvent.change(screen.getByLabelText("Emissor"), { target: { value: "Claro" } });
    enterNoCampo();
    expect(document.activeElement).toBe(screen.getByLabelText("Trecho do nome do arquivo"));
    expect(estado.ipc).not.toContain("senhas_pdf_salvar");

    esc();
    await assentar();
    expect(screen.queryByLabelText("Emissor")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Adicionar emissor" }));
  });

  it("T4: Substituir e Remover — Esc devolve o foco a quem abriu; remover leva o foco ao Adicionar e avisa", async () => {
    estado.emissores = [{ id: "e1", rotulo: "Claro", padrao: "claro" }];
    montar();
    await assentar();

    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    fireEvent.click(within(nav).getByRole("button", { name: /^Arquivos e PDFs/ }));
    await assentar();

    const btnVer = screen.queryByRole("button", { name: /Salvar senha|Ver senhas/ });
    if (btnVer) {
      fireEvent.click(btnVer);
      await assentar();
    }

    fireEvent.click(screen.getByRole("button", { name: "Substituir senha de Claro" }));
    expect(document.activeElement).toBe(screen.getByLabelText("Nova senha de Claro"));
    esc();
    await assentar();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Substituir senha de Claro" }));

    fireEvent.click(screen.getByRole("button", { name: "Remover senha de Claro" }));
    expect(focado()).toBe("Cancelar");
    esc();
    await assentar();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remover senha de Claro" }));

    fireEvent.click(screen.getByRole("button", { name: "Remover senha de Claro" }));
    fireEvent.click(screen.getByRole("button", { name: "Remover a senha de Claro agora" }));
    await waitFor(() => expect(avisarMock).toHaveBeenCalledWith("Senha de Claro removida."));
    expect(screen.getByText("Nenhuma senha salva")).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Adicionar emissor" }));
  });

  it("T5: clique duplo no mesmo tick grava uma vez só (backup e exportar)", async () => {
    montar();
    await assentar();

    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    fireEvent.click(within(nav).getByRole("button", { name: /^Backup/ }));
    await assentar();

    const backup = screen.getByRole("button", { name: "Fazer backup agora" });
    fireEvent.click(backup);
    fireEvent.click(backup);
    await assentar();
    expect(estado.ipc.filter((cmd) => cmd === "backup_executar")).toHaveLength(1);
    expect(backup).toHaveAttribute("aria-disabled", "true");
    expect(backup).not.toBeDisabled();

    fireEvent.click(within(nav).getByRole("button", { name: /^Arquivos e PDFs/ }));
    await assentar();

    const btnMais = screen.queryByRole("button", { name: /^Mais opções/ });
    if (btnMais) {
      fireEvent.click(btnMais);
      await assentar();
    }

    const exportar = screen.getByRole("button", { name: /Exportar/ });
    fireEvent.click(exportar);
    fireEvent.click(exportar);
    await assentar();

    expect(estado.ipc.filter((cmd) => cmd === "dados_exportar_csv")).toHaveLength(1);
    expect(exportar).toHaveAttribute("aria-disabled", "true");
    expect(exportar).not.toBeDisabled();

    await act(async () => estado.pendentes.dados_exportar_csv());
    await assentar();
    expect(avisarMock).toHaveBeenCalledWith("3 arquivos CSV exportados.");
    expect(screen.getByText(/Último export: 3 arquivos em C:\\export/)).toBeInTheDocument();
  });

  it("T6: interruptor gravando mantém o foco, ignora o 2º toque e confirma em 1,5 s", async () => {
    montar();
    await assentar();
    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    fireEvent.click(within(nav).getByRole("button", { name: /^Avisos e atalhos/ }));
    await assentar();

    const interruptor = screen.getByRole("switch", { name: /Avisar (sobre )?contas vencendo/ });
    act(() => interruptor.focus());
    fireEvent.click(interruptor);
    fireEvent.click(interruptor); // 2º toque no mesmo tick, antes de o `pendente` chegar
    await assentar();

    expect(interruptor).toHaveAttribute("aria-disabled", "true");
    expect(interruptor).not.toBeDisabled();
    expect(document.activeElement).toBe(interruptor);
    fireEvent.click(interruptor);
    expect(estado.ipc.filter((cmd) => cmd === "notificacoes_definir")).toHaveLength(1);

    await act(async () => estado.pendentes.notificacoes_definir());
    await assentar();
    expect(avisarMock).toHaveBeenCalledWith("Avisos de contas vencendo: desligado.");
    expect(document.activeElement).toBe(interruptor);
  });

  it("T7: Bloqueio — erro junto do campo com foco nele; Esc devolve o foco; ativar foca o título e avisa", async () => {
    montar();
    await assentar();
    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    fireEvent.click(within(nav).getByRole("button", { name: /^Proteção e PIN/ }));
    await assentar();

    fireEvent.click(screen.getByRole("button", { name: "Definir senha…" }));
    expect(document.activeElement).toBe(screen.getByLabelText("Senha"));
    fireEvent.change(screen.getByLabelText("Senha"), { target: { value: "12" } });
    enterNoCampo();
    expect(screen.getByRole("alert")).toHaveTextContent("pelo menos 4 caracteres");
    expect(document.activeElement).toBe(screen.getByLabelText("Senha"));

    esc();
    await assentar();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Definir senha…" }));

    fireEvent.click(screen.getByRole("button", { name: "Definir senha…" }));
    fireEvent.change(screen.getByLabelText("Senha"), { target: { value: "1234" } });
    fireEvent.change(screen.getByLabelText("Confirmar"), { target: { value: "1234" } });
    enterNoCampo();
    await waitFor(() => expect(avisarMock).toHaveBeenCalledWith("Bloqueio ativado."));
    expect(screen.getByText("Bloqueio ativo")).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Proteção e PIN" }));
  });

  it("T8: leitura que falha oferece Tentar de novo a 1 clique", async () => {
    estado.falharNotificacoes = true;
    montar();
    await assentar();
    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    fireEvent.click(within(nav).getByRole("button", { name: /^Avisos e atalhos/ }));
    await assentar();

    const titulo = screen.getByRole("heading", { name: "Avisos e atalhos" });
    const linha = screen.getByText("Avisar contas vencendo").closest(".row") as HTMLElement;
    expect(within(linha).getByRole("switch")).toBeDisabled();
    estado.falharNotificacoes = false;
    const tentar = within(linha).getByRole("button", { name: "Tentar de novo" });
    act(() => tentar.focus());
    fireEvent.click(tentar);
    // O botão some no próprio clique (a linha vira "Carregando…"): o foco vai ao título, nunca ao body.
    expect(document.activeElement).toBe(titulo);
    await assentar();

    expect(within(linha).queryByRole("button", { name: "Tentar de novo" })).not.toBeInTheDocument();
    expect(within(linha).getByRole("switch")).toHaveAttribute("aria-checked", "true");
  });

  it("T9: Redefinir zoom não derruba o foco ao chegar em 100%", async () => {
    montar();
    await assentar();
    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    fireEvent.click(within(nav).getByRole("button", { name: /^Aparência/ }));
    await assentar();

    const redefinir = screen.getByRole("button", { name: "Redefinir" });
    expect(redefinir).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByRole("button", { name: "Aumentar zoom" }));
    expect(redefinir).not.toHaveAttribute("aria-disabled");
    act(() => redefinir.focus());
    fireEvent.click(redefinir);
    expect(redefinir).toHaveAttribute("aria-disabled", "true");
    expect(document.activeElement).toBe(redefinir);
  });

  it("T10: backup feito pela seção Backup leva o foco e avisa", async () => {
    estado.ultimoBackup = null;
    montar();
    await assentar();

    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    fireEvent.click(within(nav).getByRole("button", { name: /^Backup/ }));
    await assentar();

    const backup = screen.getByRole("button", { name: "Fazer backup agora" });
    act(() => backup.focus());
    fireEvent.click(backup);
    await assentar();
    await act(async () => estado.pendentes.backup_executar());
    await assentar();

    expect(avisarMock).toHaveBeenCalledWith("Backup concluído.");
  });

  it("não tem controle com nome F8, Tecla para chamar ou Atalho global", async () => {
    montar();
    await assentar();
    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    const botoes = within(nav).getAllByRole("button");
    for (const botao of botoes) {
      fireEvent.click(botao);
      await assentar();
      expect(screen.queryByRole("switch", { name: /F8/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("switch", { name: /Tecla para chamar/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("switch", { name: /Atalho global/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /F8/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Tecla para chamar/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Atalho global/i })).not.toBeInTheDocument();
      expect(screen.queryByText(/F8/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/Tecla para chamar/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/Atalho global/i)).not.toBeInTheDocument();
    }
  });
});


describe("Menu de assuntos (redesenho F)", () => {
  it("T1 abertura sem state: «Proteção e PIN» aberto; menu nav aria-label=\"Assuntos\" com 6 botões na ordem de CATS e o ativo com aria-current=\"true\"", async () => {
    montar();
    await assentar();

    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    const botoes = within(nav).getAllByRole("button");
    expect(botoes).toHaveLength(6);

    const nomesEsperados = [
      "Proteção e PIN",
      "Backup",
      "Arquivos e PDFs",
      "Avisos e atalhos",
      "Aparência",
      "Sobre",
    ];
    nomesEsperados.forEach((nome, i) => {
      expect(botoes[i]).toHaveTextContent(nome);
    });

    expect(botoes[0]).toHaveAttribute("aria-current", "true");
    botoes.slice(1).forEach((b) => {
      expect(b).not.toHaveAttribute("aria-current", "true");
    });

    expect(screen.getByRole("heading", { level: 2, name: "Proteção e PIN" })).toBeInTheDocument();
  });

  it("T2 ordem do Tab: botão do Topo Zen → botões do menu → controles do assunto → «Mais opções»", async () => {
    const user = userEvent.setup();
    montar();
    await assentar();

    // 1. Botão da pendência do Topo Zen
    const botaoProximo = screen.getByRole("button", { name: "Ligar PIN" });
    await user.tab();
    expect(botaoProximo).toHaveFocus();

    // 2. Botões do menu
    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    const botoesMenu = within(nav).getAllByRole("button");
    for (const botao of botoesMenu) {
      await user.tab();
      expect(botao).toHaveFocus();
    }

    // 3. Controles do assunto até «Mais opções»
    const botaoMais = screen.getByRole("button", { name: /^Mais opções/ });
    while (document.activeElement !== botaoMais) {
      await user.tab();
    }
    expect(botaoMais).toHaveFocus();
  });

  it("T3 Enter num item do menu abre o assunto e leva o foco ao título (h2) dele; o próximo Tab cai no primeiro controle", async () => {
    const user = userEvent.setup();
    montar();
    await assentar();

    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    const botaoBackup = within(nav).getByRole("button", { name: /^Backup/ });
    botaoBackup.focus();
    expect(botaoBackup).toHaveFocus();

    await user.keyboard("{Enter}");
    await assentar();

    const tituloBackup = screen.getByRole("heading", { level: 2, name: "Backup" });
    expect(tituloBackup).toHaveFocus();

    await user.tab();
    expect(screen.getByRole("button", { name: "Fazer backup agora" })).toHaveFocus();
  });

  it("T4 Enter no botão de pendência do Topo Zen abre o assunto correspondente", async () => {
    const user = userEvent.setup();
    montar();
    await assentar();

    const botaoProximo = screen.getByRole("button", { name: "Ligar PIN" });
    botaoProximo.focus();
    expect(botaoProximo).toHaveFocus();

    await user.keyboard("{Enter}");
    await assentar();

    const titulo = screen.getByRole("heading", { level: 2, name: "Proteção e PIN" });
    expect(titulo).toBeInTheDocument();
  });

  it("T5 «Mais opções (N) ▾»: Enter abre, o botão passa a «Esconder (N) ▴» com aria-expanded=\"true\" e o foco fica nele; Esc fecha e o foco continua no botão", async () => {
    const user = userEvent.setup();
    montar();
    await assentar();

    const botaoMais = screen.getByRole("button", { name: /^Mais opções \(\d+\)/ });
    expect(botaoMais).toHaveAttribute("aria-expanded", "false");
    botaoMais.focus();
    expect(botaoMais).toHaveFocus();

    await user.keyboard("{Enter}");
    await assentar();

    const botaoEsconder = screen.getByRole("button", { name: /^Esconder \(\d+\)/ });
    expect(botaoEsconder).toHaveAttribute("aria-expanded", "true");
    expect(botaoEsconder).toHaveFocus();

    await user.keyboard("{Escape}");
    await assentar();

    const botaoFechado = screen.getByRole("button", { name: /^Mais opções \(\d+\)/ });
    expect(botaoFechado).toHaveAttribute("aria-expanded", "false");
    expect(botaoFechado).toHaveFocus();
  });

  it("T6 state.secao = SECAO_SENHAS_PDF abre «Arquivos e PDFs» com o foco na linha Senhas de PDF, uma vez só", async () => {
    montar({ pathname: "/configuracoes", state: { secao: SECAO_SENHAS_PDF } });
    await assentar();

    expect(screen.getByRole("heading", { level: 2, name: "Arquivos e PDFs" })).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    expect(within(nav).getByRole("button", { name: /^Arquivos e PDFs/ })).toHaveAttribute("aria-current", "true");

    const linha = screen.getByText("Senhas de PDF").closest(".row") ?? screen.getByText("Senhas de PDF");
    expect(linha).toHaveFocus();
  });

  it("T7 ação irreversível em diálogo (Cópias sem cifra · «Apagar N cópias»): Esc cancela e devolve o foco ao botão de origem", async () => {
    const user = userEvent.setup();
    montar();
    await assentar();

    const botaoMais = screen.getByRole("button", { name: /^Mais opções/ });
    botaoMais.focus();
    await user.keyboard("{Enter}");
    await assentar();

    const botaoApagar = screen.getByRole("button", { name: /^Apagar \d+ cópias/ });
    botaoApagar.focus();
    await user.keyboard("{Enter}");
    await assentar();

    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await assentar();

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(botaoApagar).toHaveFocus());
  });

  it("B2-CFG-9: mudarAssunto sob StrictMode foca o título uma única vez ao reclicar o assunto ativo", async () => {
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <StrictMode>
        <QueryClientProvider client={cliente}>
          <MemoryRouter initialEntries={["/configuracoes"]}>
            <Configuracoes />
          </MemoryRouter>
        </QueryClientProvider>
      </StrictMode>,
    );
    await assentar();

    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    const btnBackup = within(nav).getByRole("button", { name: /^Backup/ });
    fireEvent.click(btnBackup);
    await assentar();

    const titulo = screen.getByRole("heading", { level: 2, name: "Backup" });
    const focusSpy = vi.spyOn(titulo, "focus");

    fireEvent.click(btnBackup);
    await assentar();

    expect(focusSpy).toHaveBeenCalledTimes(1);
  });

  it("INT-CFG-C4: setas ↑/↓/Home/End no menu Assuntos movem o foco circularmente e respeitam guardas IME/repeat/modificadores", async () => {
    montar();
    await assentar();

    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    const botoes = within(nav).getAllByRole("button");
    act(() => botoes[0].focus());
    expect(botoes[0]).toHaveFocus();

    fireEvent.keyDown(botoes[0], { key: "ArrowDown" });
    expect(botoes[1]).toHaveFocus();

    fireEvent.keyDown(botoes[1], { key: "ArrowUp" });
    expect(botoes[0]).toHaveFocus();

    // Circular para o último
    fireEvent.keyDown(botoes[0], { key: "ArrowUp" });
    expect(botoes[5]).toHaveFocus();

    // Circular de volta ao primeiro
    fireEvent.keyDown(botoes[5], { key: "ArrowDown" });
    expect(botoes[0]).toHaveFocus();

    fireEvent.keyDown(botoes[0], { key: "End" });
    expect(botoes[5]).toHaveFocus();

    fireEvent.keyDown(botoes[5], { key: "Home" });
    expect(botoes[0]).toHaveFocus();

    // Guardas: isComposing, keyCode 229, repeat, ctrlKey, defaultPrevented não movem foco
    fireEvent.keyDown(botoes[0], { key: "ArrowDown", isComposing: true });
    expect(botoes[0]).toHaveFocus();
    fireEvent.keyDown(botoes[0], { key: "ArrowDown", keyCode: 229 });
    expect(botoes[0]).toHaveFocus();
    fireEvent.keyDown(botoes[0], { key: "ArrowDown", repeat: true });
    expect(botoes[0]).toHaveFocus();
    fireEvent.keyDown(botoes[0], { key: "ArrowDown", ctrlKey: true });
    expect(botoes[0]).toHaveFocus();
    const prevenido = createEvent.keyDown(botoes[0], { key: "ArrowDown" });
    prevenido.preventDefault();
    fireEvent(botoes[0], prevenido);
    expect(botoes[0]).toHaveFocus();
  });

  it("INT-CFG-C5: PassoZoom tem role='group' nomeado e aceita ←/→/↑/↓/Home/End com guardas", async () => {
    montar();
    await assentar();

    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    fireEvent.click(within(nav).getByRole("button", { name: /^Aparência/ }));
    await assentar();

    try {
      const grupo = screen.getByRole("group", { name: "Zoom da interface" });
      const btnAumentar = within(grupo).getByRole("button", { name: "Aumentar zoom" });
      const btnDiminuir = within(grupo).getByRole("button", { name: "Diminuir zoom" });

      act(() => btnAumentar.focus());
      expect(screen.getByText("100%")).toBeInTheDocument();

      fireEvent.keyDown(btnAumentar, { key: "ArrowRight" });
      expect(screen.getByText("110%")).toBeInTheDocument();

      // Guardas: IME/repeat/ctrlKey não alteram o zoom
      fireEvent.keyDown(btnAumentar, { key: "ArrowRight", isComposing: true });
      fireEvent.keyDown(btnAumentar, { key: "ArrowRight", repeat: true });
      fireEvent.keyDown(btnAumentar, { key: "ArrowRight", ctrlKey: true });
      expect(screen.getByText("110%")).toBeInTheDocument();

      fireEvent.keyDown(btnAumentar, { key: "ArrowLeft" });
      expect(screen.getByText("100%")).toBeInTheDocument();

      // Home/End movem foco entre os botões do controle
      fireEvent.keyDown(btnAumentar, { key: "Home" });
      expect(btnDiminuir).toHaveFocus();
      fireEvent.keyDown(btnDiminuir, { key: "End" });
      expect(btnAumentar).toHaveFocus();
    } finally {
      const redefinir = screen.queryByRole("button", { name: "Redefinir" });
      if (redefinir && redefinir.getAttribute("aria-disabled") !== "true") {
        fireEvent.click(redefinir);
      }
    }
  });

  it("INT-CFG-C6: MaisOpcoes e cancelarComEsc ignoram Esc com isComposing, keyCode 229, repeat, ctrl/alt/meta ou defaultPrevented", async () => {
    montar();
    await assentar();

    const botaoMais = screen.getByRole("button", { name: /^Mais opções \(\d+\)/ });
    fireEvent.click(botaoMais);
    await assentar();

    const botaoEsconder = screen.getByRole("button", { name: /^Esconder \(\d+\)/ });
    expect(botaoEsconder).toHaveAttribute("aria-expanded", "true");

    // No botão toggle: Esc com guardas não fecha
    fireEvent.keyDown(botaoEsconder, { key: "Escape", isComposing: true });
    fireEvent.keyDown(botaoEsconder, { key: "Escape", keyCode: 229 });
    fireEvent.keyDown(botaoEsconder, { key: "Escape", repeat: true });
    fireEvent.keyDown(botaoEsconder, { key: "Escape", ctrlKey: true });
    fireEvent.keyDown(botaoEsconder, { key: "Escape", altKey: true });
    fireEvent.keyDown(botaoEsconder, { key: "Escape", metaKey: true });
    const escPrevenidoBotao = createEvent.keyDown(botaoEsconder, { key: "Escape" });
    escPrevenidoBotao.preventDefault();
    fireEvent(botaoEsconder, escPrevenidoBotao);
    expect(botaoEsconder).toHaveAttribute("aria-expanded", "true");

    // Dentro da caixa avançada (.adv-box): Esc com guardas não fecha
    const caixa = document.querySelector(".adv-box") as HTMLElement;
    const primeiroControle = within(caixa).getAllByRole("switch")[0] ?? caixa;
    fireEvent.keyDown(primeiroControle, { key: "Escape", isComposing: true });
    fireEvent.keyDown(primeiroControle, { key: "Escape", keyCode: 229 });
    fireEvent.keyDown(primeiroControle, { key: "Escape", repeat: true });
    fireEvent.keyDown(primeiroControle, { key: "Escape", ctrlKey: true });
    const escPrevenidoCaixa = createEvent.keyDown(primeiroControle, { key: "Escape" });
    escPrevenidoCaixa.preventDefault();
    fireEvent(primeiroControle, escPrevenidoCaixa);
    expect(botaoEsconder).toHaveAttribute("aria-expanded", "true");

    // Esc simples fecha e devolve foco ao botão
    fireEvent.keyDown(primeiroControle, { key: "Escape" });
    await assentar();
    const botaoFechado = screen.getByRole("button", { name: /^Mais opções \(\d+\)/ });
    expect(botaoFechado).toHaveAttribute("aria-expanded", "false");
    expect(botaoFechado).toHaveFocus();
  });
});
