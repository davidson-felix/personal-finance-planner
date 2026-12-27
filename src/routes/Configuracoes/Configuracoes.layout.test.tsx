import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Configuracoes } from "./Configuracoes";

/*
 * Guardião de layout e acessibilidade da Proposta B (decisão D-CFG-B de 28/11/2026).
 * Trava as decisões arquiteturais aprovadas de produto:
 * 1. Fim da 2ª sidebar: coluna única centrada (max-w-3xl), abas horizontais no topo (.b-nav), h1 > h2.
 * 2. Resumo 3s: faixa compacta com 3 cartões OLED (zero bg-cta, zero <h*>, sem falso alerta em isPending).
 * 3. Cards OLED agrupados (GrupoConfig) com bg-surface e .row intacto; hover OLED bg-bg-elevated -> hover:bg-surface-hover.
 * 4. WCAG: estritamente <= 1 botão de ação bg-cta na tela inteira.
 */

const estado = vi.hoisted(() => ({
  bloqueioAtivo: false,
  ultimoBackup: new Date().toISOString() as string | null,
  testeOk: true,
  senhaPdfFalta: false,
  appRoot: "D:\\Contas" as string | null,
  segurarQueries: false,
}));

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setZoom: vi.fn(async () => {}) }) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

vi.mock("@/lib/tauri", async (importarOriginal) => {
  const original = await importarOriginal<typeof import("@/lib/tauri")>();
  const invokeCommand = vi.fn(async (cmd: string) => {
    if (estado.segurarQueries && ["seguranca_read", "protecao_status", "backup_status"].includes(cmd)) {
      return new Promise(() => {});
    }
    switch (cmd) {
      case "app_get_root":
        return { root: estado.appRoot, discovered: estado.appRoot !== null, raizAusente: false, dados: "C:\\dados" };
      case "backup_status":
        return { configurado: true, destino: "D:\\backups", ultimoBackup: estado.ultimoBackup };
      case "extracao_status":
        return { ok: true, versao: "1.0", senhaPdfFalta: estado.senhaPdfFalta };
      case "protecao_status":
        return {
          totalCamadas: 8,
          camadasLigadas: 3,
          discoProtegido: { ativo: false, declaradoEm: null },
          pastasSeguras: { ativo: true, ultimaVerificacao: null, alertaSincronizacao: null, pastasAfetadas: [] },
          bancoCifrado: { ativo: false, ativadoEm: null, backupRecenteDisponivel: false, migracaoPendente: false },
          modoPrivacidade: { ativo: true, sempreAbrirOculto: false },
          capturaBloqueada: { ativo: false, naoAplicada: false },
          bloqueioInatividade: { ativo: false, minutos: 15, travarNaBandeja: false },
          backupCifrado: { ultimoTesteEm: estado.testeOk ? new Date().toISOString() : null, validoParaBancoCifrado: false },
          resumoIA: { ativo: false, caminhoArquivo: null },
        };
      case "seguranca_read":
        return { ativo: estado.bloqueioAtivo, minutosAutoTrava: 5, recuperacaoAtiva: false, limiteAtivo: true, exportarPedePin: true };
      case "senhas_pdf_listar":
        return [];
      case "notificacoes_read":
        return { ligadas: true };
      case "interface_preferencias_ler":
        return { compacto: false, essencial: false };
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
  return render(
    <QueryClientProvider client={cliente}>
      <MemoryRouter initialEntries={["/configuracoes"]}>
        <Configuracoes />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function botoesAcaoCta(container: HTMLElement): HTMLButtonElement[] {
  return Array.from(container.querySelectorAll<HTMLButtonElement>("button:not([role='switch'])")).filter((btn) =>
    btn.classList.contains("bg-cta"),
  );
}

beforeEach(() => {
  estado.bloqueioAtivo = false;
  estado.ultimoBackup = new Date().toISOString();
  estado.testeOk = true;
  estado.senhaPdfFalta = false;
  estado.appRoot = "D:\\Contas";
  estado.segurarQueries = false;
  Element.prototype.scrollIntoView = vi.fn();
});

describe("Guardião de layout: Proposta B (decisão D-CFG-B de 28/11/2026)", () => {
  it("tem exatamente 1 h1 'Configurações' no topo com hierarquia h1 > h2 e 1 h2 para o assunto ativo", async () => {
    montar();
    await assentar();

    const h1List = screen.getAllByRole("heading", { level: 1 });
    expect(h1List).toHaveLength(1);
    expect(h1List[0]).toHaveTextContent("Configurações");
    expect(h1List[0].className).toContain("text-2xl");

    const h2List = screen.getAllByRole("heading", { level: 2 });
    expect(h2List).toHaveLength(1);
    expect(h2List[0]).toHaveTextContent("Proteção e PIN");
    expect(h2List[0].className).toContain("text-lg");
  });

  it("o cabeçalho do assunto não contém chips 'Ver' ou 'Tudo certo' redundantes", async () => {
    montar();
    await assentar();

    const titulo = screen.getByRole("heading", { level: 2, name: "Proteção e PIN" });
    const container = titulo.parentElement;
    expect(container?.querySelector(".chip")).toBeNull();
  });

  it("elimina a 2ª sidebar: coluna única centrada (max-w-3xl) com abas horizontais no topo", async () => {
    const { container } = montar();
    await assentar();

    const pagina = container.querySelector(".pagina");
    expect(pagina?.className).toContain("max-w-3xl");
    expect(pagina?.className).toContain("mx-auto");

    const corpo = container.querySelector(".b");
    expect(corpo?.className).toContain("flex-col");
    expect(corpo?.className).not.toContain("grid-cols-[172px_minmax(0,1fr)]");

    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    expect(nav.className).toContain("border-b");
    expect(nav.className).toContain("flex-wrap");
    expect(nav.className).not.toContain("flex-col");

    const abaAtiva = within(nav).getByRole("button", { name: /^Proteção e PIN/ });
    expect(abaAtiva).toHaveAttribute("aria-current", "true");
    expect(abaAtiva.className).toContain("after:bg-cta");

    const main = container.querySelector(".b-main");
    expect(main?.className).toContain("w-full");
    expect(main?.className).not.toContain("max-w-[640px]");
  });

  it("renderiza faixa compacta de Resumo 3s com 3 cartões, zero bg-cta e zero headings", async () => {
    estado.bloqueioAtivo = true;
    estado.ultimoBackup = new Date().toISOString();
    montar();
    await assentar();

    const resumo = screen.getByRole("region", { name: "Resumo rápido" });
    expect(resumo).toBeInTheDocument();
    expect(resumo.className).toContain("resumo-3s");
    expect(resumo.className).toContain("sm:grid-cols-3");

    const cartoes = resumo.querySelectorAll(":scope > div");
    expect(cartoes).toHaveLength(3);
    cartoes.forEach((cartao) => {
      expect(cartao.className).toContain("bg-surface");
      expect(cartao.className).not.toContain("bg-cta");
    });

    expect(resumo.querySelectorAll("h1, h2, h3, h4, h5, h6")).toHaveLength(0);
    expect(within(resumo).getByText("PIN ao abrir")).toBeInTheDocument();
    expect(within(resumo).getByText("Ativo · 5 min")).toBeInTheDocument();
    expect(within(resumo).getByText("Camadas do cofre")).toBeInTheDocument();
    expect(within(resumo).getByText("3 de 8 ligadas")).toBeInTheDocument();
    expect(within(resumo).getByText("Último backup")).toBeInTheDocument();
    expect(within(resumo).getByText("Em dia")).toBeInTheDocument();
  });

  it("Resumo 3s não pisca falso alerta durante isPending das queries", () => {
    estado.segurarQueries = true;
    const { container } = montar();

    const resumo = container.querySelector(".resumo-3s") as HTMLElement;
    expect(resumo).toBeInTheDocument();
    expect(within(resumo).getAllByText("Verificando…")).toHaveLength(3);
    expect(within(resumo).queryByText("Desligado")).not.toBeInTheDocument();
    expect(within(resumo).queryByText("Sem backup ainda")).not.toBeInTheDocument();
    expect(within(resumo).queryByText("Desatualizado")).not.toBeInTheDocument();
  });

  it("Resumo 3s distingue Sem backup ainda e Desatualizado corretamente", async () => {
    estado.ultimoBackup = null;
    const { unmount } = montar();
    await assentar();
    expect(screen.getByText("Sem backup ainda")).toBeInTheDocument();
    unmount();

    const dezDiasMs = 10 * 24 * 60 * 60 * 1000;
    estado.ultimoBackup = new Date(Date.now() - dezDiasMs).toISOString();
    montar();
    await assentar();
    expect(screen.getByText("Desatualizado")).toBeInTheDocument();
  });

  it("agrupa linhas em cards OLED (GrupoConfig com bg-surface) e usa repouso bg-bg-elevated nos controles", async () => {
    const { container } = montar();
    await assentar();

    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    fireEvent.click(within(nav).getByRole("button", { name: /^Avisos e atalhos/ }));
    await assentar();

    const main = container.querySelector(".b-main") as HTMLElement;
    expect(within(main).getByText("Notificações")).toBeInTheDocument();
    expect(within(main).getByText("Rodapé")).toBeInTheDocument();
    expect(main.querySelectorAll(".bg-surface").length).toBeGreaterThanOrEqual(2);

    fireEvent.click(within(nav).getByRole("button", { name: /^Aparência/ }));
    await assentar();
    expect(within(main).getByText("Interface & Zoom")).toBeInTheDocument();
    expect(within(main).getByText("Identidade & Sistema")).toBeInTheDocument();
    const btnRedefinir = within(main).getByRole("button", { name: "Redefinir" });
    expect(btnRedefinir.className).toContain("bg-bg-elevated");
    expect(btnRedefinir.className).toContain("hover:bg-surface-hover");
  });

  it("com pendência ativa existe estritamente 1 botão de ação bg-cta na tela inteira", async () => {
    estado.bloqueioAtivo = false; // gera pendência "Ligar PIN"
    const { container } = montar();
    await assentar();

    const ctaButtons = botoesAcaoCta(container);
    expect(ctaButtons).toHaveLength(1);
    expect(ctaButtons[0]).toHaveTextContent("Ligar PIN");
  });

  it("sem pendências ativas o topo fica silencioso e nenhum botão de ação bg-cta fica poluindo a tela básica", async () => {
    estado.bloqueioAtivo = true;
    estado.ultimoBackup = new Date().toISOString();
    estado.testeOk = true;
    estado.senhaPdfFalta = false;

    const { container } = montar();
    await assentar();

    expect(container.querySelector(".proximo")).toBeNull();
    expect(botoesAcaoCta(container)).toHaveLength(0);
  });

  it("(INT-CFG-B5) em Arquivos e PDFs com senhaPdfFalta e emissores vazios expandido, há estritamente 1 botão bg-cta na tela", async () => {
    estado.bloqueioAtivo = true;
    estado.ultimoBackup = new Date().toISOString();
    estado.testeOk = true;
    estado.senhaPdfFalta = true;

    const { container } = montar();
    await assentar();

    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    fireEvent.click(within(nav).getByRole("button", { name: /^Arquivos e PDFs/ }));
    await assentar();

    const main = container.querySelector(".b-main") as HTMLElement;
    fireEvent.click(within(main).getByRole("button", { name: "Salvar senha" }));
    await assentar();

    expect(within(main).getByRole("button", { name: "Adicionar emissor" })).toBeInTheDocument();

    const ctaButtons = botoesAcaoCta(container);
    expect(ctaButtons).toHaveLength(1);
    expect(container.querySelector(".proximo")).toContainElement(ctaButtons[0]);
  });

  it("INT-CFG-C12: em «Arquivos e PDFs» sem pasta configurada e com pendência no topo, mantém estritamente 1 bg-cta na tela", async () => {
    estado.bloqueioAtivo = false;
    estado.appRoot = null;

    const { container } = montar();
    await assentar();

    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    fireEvent.click(within(nav).getByRole("button", { name: /^Arquivos e PDFs/ }));
    await assentar();

    const ctaButtons = botoesAcaoCta(container);
    expect(ctaButtons).toHaveLength(1);
    expect(ctaButtons[0]).toHaveTextContent("Ligar PIN");
  });
});
