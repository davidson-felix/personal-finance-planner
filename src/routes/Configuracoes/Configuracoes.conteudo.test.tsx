import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Configuracoes } from "./Configuracoes";

/*
 * Conteúdo da rota Configurações redesenho Fções-redesenho.md, item 1.2).
 * Fonte da verdade: (CATS, ITENS, faixaSaude, PASSOS).
 * Exceções E1 (sem F8) e E2 (4 linhas em «Mais opções»).
 */

const estado = vi.hoisted(() => ({
  ipc: [] as string[],
  ultimoBackup: new Date().toISOString() as string | null,
  bloqueioAtivo: false,
  testeOk: false,
  senhaPdfFalta: false,
  senhasPdfCount: 4,
  pastaFaturas: "D:\\Contas\\AAAA\\Contas\\MÊS",
  protecoesLigadas: 2,
  falharNotificacoes: false,
}));

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setZoom: vi.fn(async () => {}) }) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

vi.mock("@/lib/tauri", async (importarOriginal) => {
  const original = await importarOriginal<typeof import("@/lib/tauri")>();
  const invokeCommand = vi.fn(async (cmd: string, _args?: Record<string, unknown>) => {
    estado.ipc.push(cmd);
    const copia = <T,>(valor: T): T => JSON.parse(JSON.stringify(valor)) as T;
    switch (cmd) {
      case "app_get_root":
        return copia({ root: estado.pastaFaturas, discovered: false, raizAusente: false, dados: "C:\\dados" });
      case "backup_status":
        return copia({ configurado: true, destino: "D:\\backups", ultimoBackup: estado.ultimoBackup });
      case "backup_executar":
        estado.ultimoBackup = new Date().toISOString();
        return copia({ configurado: true, destino: "D:\\backups", ultimoBackup: estado.ultimoBackup });
      case "dados_exportar_csv":
        return copia({ cancelado: false, arquivos: 3, pasta: "C:\\export" });
      case "extracao_status":
        return copia({ ok: true, versao: "1.0", senhaPdfFalta: estado.senhaPdfFalta });
      case "protecao_status":
        return copia({
          totalCamadas: 8,
          camadasLigadas: estado.protecoesLigadas,
          discoProtegido: { ativo: false, declaradoEm: null },
          pastasSeguras: { ativo: true, ultimaVerificacao: null, alertaSincronizacao: null, pastasAfetadas: [] },
          bancoCifrado: { ativo: false, ativadoEm: null, backupRecenteDisponivel: false, migracaoPendente: false },
          modoPrivacidade: { ativo: true, sempreAbrirOculto: false },
          capturaBloqueada: { ativo: false, naoAplicada: false },
          bloqueioInatividade: { ativo: false, minutos: 15, travarNaBandeja: false },
          backupCifrado: {
            ultimoTesteEm: estado.testeOk ? new Date().toISOString() : null,
            validoParaBancoCifrado: false,
          },
          resumoIA: { ativo: false, caminhoArquivo: null },
        });
      case "seguranca_read":
        return copia({
          ativo: estado.bloqueioAtivo,
          minutosAutoTrava: 5,
          recuperacaoAtiva: false,
          limiteAtivo: true,
          exportarPedePin: true,
        });
      case "senhas_pdf_listar":
        return copia(
          Array.from({ length: estado.senhasPdfCount }, (_, i) => ({
            id: `e${i}`,
            rotulo: `Emissor ${i}`,
            padrao: `em${i}`,
          })),
        );
      case "notificacoes_read":
        if (estado.falharNotificacoes) throw new Error("banco indisponível");
        return copia({ ligadas: true });
      case "interface_preferencias_ler":
        return copia({ compacto: false, essencial: false });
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
  estado.ultimoBackup = new Date().toISOString();
  estado.bloqueioAtivo = false;
  estado.testeOk = false;
  estado.senhaPdfFalta = false;
  estado.senhasPdfCount = 4;
  estado.pastaFaturas = "D:\\Contas\\AAAA\\Contas\\MÊS";
  estado.protecoesLigadas = 2;
  estado.falharNotificacoes = false;
  Element.prototype.scrollIntoView = vi.fn();
});

describe("Configurações: conteúdo idêntico ao protótipo F", () => {
  it("C1 para cada assunto, as linhas visíveis (rótulo e descrição) são exatamente as de ITENS com adv falso, na mesma ordem; com «Mais opções» aberto, as de adv verdadeiro mais as da exceção E2, na mesma ordem. Tabela esperada escrita no teste (copiada do protótipo), não gerada.", async () => {
    estado.testeOk = true;
    const user = userEvent.setup();
    montar();
    await assentar();

    const TABELA_ESPERADA: Record<
      string,
      {
        nome: string;
        basico: { rotulo: string; descricao: string }[];
        maisOpcoes: { rotulo: string; descricao: string }[];
      }
    > = {
      protecao: {
        nome: "Proteção e PIN",
        basico: [
          { rotulo: "Esconder valores", descricao: "Troca dinheiro por •••• na tela. Atalho Ctrl+Shift+P." },
          { rotulo: "Pedir PIN ao abrir", descricao: "O app abre trancado até você digitar o PIN." },
          { rotulo: "Trancar quando eu sair", descricao: "Tranca depois de alguns minutos parado." },
          { rotulo: "Minutos até trancar", descricao: "Vale quando «Trancar quando eu sair» está ligado." },
          { rotulo: "Bloquear prints da janela", descricao: "Seus prints de conferência também saem pretos." },
        ],
        maisOpcoes: [
          { rotulo: "Pedir PIN ao exportar", descricao: "Antes de gerar CSV ou backup." },
          { rotulo: "Limpar o que copiei após 30 s", descricao: "Apaga a área de transferência depois de copiar um valor." },
          { rotulo: "Banco cifrado", descricao: "A chave fica no Cofre do Windows." },
          { rotulo: "Avisar se os dados estão na nuvem", descricao: "OneDrive, Drive, Dropbox ou Syncthing. Não move nada." },
          { rotulo: "Disco protegido", descricao: "Confirme que o disco usa BitLocker." },
          { rotulo: "Chave de recuperação", descricao: "Sem ela, um PIN esquecido não tem volta." },
          { rotulo: "Resumo para IA", descricao: "Só totais por classe e metas. Sem contas nem CPF." },
          { rotulo: "Cópias sem cifra", descricao: "Backups antigos que ficaram sem proteção." },
          { rotulo: "Limitar tentativas de PIN", descricao: "5 erros travam o PIN por 30 s, dobrando até 15 min. Nada é apagado." },
        ],
      },
      backup: {
        nome: "Backup",
        basico: [
          { rotulo: "Último backup", descricao: "O app faz um por dia sozinho." },
          { rotulo: "Backup manual", descricao: "Cópia datada do banco na pasta escolhida." },
          { rotulo: "Teste de restauração", descricao: "Testado hoje. Vale por 7 dias." },
          { rotulo: "Cópia extra", descricao: "Uma segunda cópia em OneDrive ou pendrive." },
        ],
        maisOpcoes: [
          { rotulo: "Backup cifrado (.planbak)", descricao: "Arquivo protegido por frase, para guardar fora do PC." },
          { rotulo: "Restaurar um backup", descricao: "Troca os dados atuais por uma cópia antiga." },
        ],
      },
      arquivos: {
        nome: "Arquivos e PDFs",
        basico: [
          { rotulo: "Pasta das faturas", descricao: "D:\\Contas\\AAAA\\Contas\\MÊS" },
          { rotulo: "Senhas de PDF", descricao: "4 salvas. Todas as faturas abrem." },
        ],
        maisOpcoes: [
          { rotulo: "Pasta do banco", descricao: "Para abrir no Power BI ou no DB Browser." },
          { rotulo: "Exportar dados", descricao: "Planilhas com gastos, carteira e orçamento." },
          { rotulo: "Importar do app antigo", descricao: "Uso único: traz lançamentos e metas do app Electron." },
          { rotulo: "Varredura das faturas antigas", descricao: "Varre em segundo plano as faturas de 2023 a 2025 com valores pendentes e atualiza o gráfico «Evolução de Gastos»." },
        ],
      },
      avisos: {
        nome: "Avisos e atalhos",
        basico: [
          { rotulo: "Avisar contas vencendo", descricao: "Aviso do Windows quando uma conta pendente vence." },
          { rotulo: "Frase do dia no rodapé", descricao: "Clique na frase para ver a fonte." },
          { rotulo: "Cotações no rodapé", descricao: "Faixa com dólar, Ibovespa e outros." },
        ],
        maisOpcoes: [],
      },
      aparencia: {
        nome: "Aparência",
        basico: [
          { rotulo: "Tamanho de tudo", descricao: "Também com Ctrl + roda do mouse. Ctrl 0 volta a 100%." },
          { rotulo: "Modo compacto", descricao: "Menos espaço entre as linhas." },
          { rotulo: "Só o essencial", descricao: "Esconde gráficos e detalhes extras nas outras abas." },
          { rotulo: "Ícone do app", descricao: "Na janela, na barra de tarefas e na bandeja." },
          { rotulo: "Abrir junto com o Windows", descricao: "Fica na bandeja até você chamar." },
        ],
        maisOpcoes: [],
      },
      sobre: {
        nome: "Sobre",
        basico: [
          { rotulo: "Versão", descricao: "Build aberto agora." },
        ],
        maisOpcoes: [],
      },
    };

    const nav = screen.getByRole("navigation", { name: "Assuntos" });

    for (const [, config] of Object.entries(TABELA_ESPERADA)) {
      const botaoNav = within(nav).getByRole("button", { name: new RegExp(`^${config.nome}`) });
      await user.click(botaoNav);
      await assentar();

      const secaoPrincipal = document.querySelector(".b-main") as HTMLElement;
      expect(secaoPrincipal).toBeInTheDocument();

      // Confere linhas básicas (elementos .row de .b-main que NÃO estão dentro de .adv-box)
      const todasLinhas = Array.from(secaoPrincipal.querySelectorAll(".row"));
      const linhasBasicas = todasLinhas.filter((linha) => !linha.closest(".adv-box"));
      expect(linhasBasicas.length).toBe(config.basico.length);
      config.basico.forEach((itemEsperado, index) => {
        const linha = linhasBasicas[index];
        const rotulo = linha.querySelector(".rl")?.textContent?.trim();
        const desc = linha.querySelector(".rd")?.textContent?.trim();
        expect(rotulo).toBe(itemEsperado.rotulo);
        expect(desc).toBe(itemEsperado.descricao);
      });

      // Confere «Mais opções» (elementos .row dentro de .adv-box)
      if (config.maisOpcoes.length > 0) {
        const botaoMais = within(secaoPrincipal).getByRole("button", {
          name: new RegExp(`^Mais opções \\(${config.maisOpcoes.length}\\)`),
        });
        await user.click(botaoMais);
        await assentar();

        const caixaAvancada = secaoPrincipal.querySelector(".adv-box") as HTMLElement;
        expect(caixaAvancada).toBeInTheDocument();

        const linhasAvancadas = Array.from(caixaAvancada.querySelectorAll(".row"));
        expect(linhasAvancadas.length).toBe(config.maisOpcoes.length);
        config.maisOpcoes.forEach((itemEsperado, index) => {
          const linha = linhasAvancadas[index];
          const rotulo = linha.querySelector(".rl")?.textContent?.trim();
          const desc = linha.querySelector(".rd")?.textContent?.trim();
          expect(rotulo).toBe(itemEsperado.rotulo);
          expect(desc).toBe(itemEsperado.descricao);
        });
      }
    }
  });

  it("C2 título e descrição de cada assunto iguais a CATS (a de Avisos sem «tecla F8», E1); sem chip redundante no título (Opção 5 Zen)", async () => {
    const user = userEvent.setup();
    montar();
    await assentar();

    const CATS_ESPERADOS = [
      { id: "protecao", nome: "Proteção e PIN", desc: "Quem vê seus valores e quando o app tranca." },
      { id: "backup", nome: "Backup", desc: "Cópias do banco e o teste de que elas abrem." },
      { id: "arquivos", nome: "Arquivos e PDFs", desc: "Onde ficam as faturas e como o app lê cada uma." },
      { id: "avisos", nome: "Avisos e atalhos", desc: "Lembretes do Windows e o rodapé." },
      { id: "aparencia", nome: "Aparência", desc: "Tamanho, ícone e como o app abre." },
      { id: "sobre", nome: "Sobre", desc: "Versão que está aberta agora." },
    ];

    const nav = screen.getByRole("navigation", { name: "Assuntos" });

    for (const cat of CATS_ESPERADOS) {
      const botaoNav = within(nav).getByRole("button", { name: new RegExp(`^${cat.nome}`) });
      await user.click(botaoNav);
      await assentar();

      const titulo = screen.getByRole("heading", { level: 2, name: cat.nome });
      expect(titulo).toBeInTheDocument();

      const sub = document.querySelector(".b-main .sub");
      expect(sub?.textContent?.trim()).toBe(cat.desc);

      // Na Opção 5 Zen não há chip poluindo o título h2
      const cabecalho = titulo.parentElement as HTMLElement;
      expect(cabecalho.querySelector(".chip")).toBeNull();
    }
  });

  it("C3 Topo Zen (Opção 5): cabeçalho limpo com h1 e pendência resumida à direita; sem chips pesados", async () => {
    // Com pendência: exibe resumo e botão ciano discreto
    estado.bloqueioAtivo = false;
    montar();
    await assentar();

    expect(screen.getByRole("heading", { level: 1, name: "Configurações" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ligar PIN" })).toBeInTheDocument();
    expect(screen.getByText("Sem PIN ao abrir")).toBeInTheDocument();

    cleanup();

    // Sem pendência: topo silencioso sem chips
    estado.bloqueioAtivo = true;
    estado.ultimoBackup = new Date().toISOString();
    estado.testeOk = true;
    estado.senhaPdfFalta = false;

    montar();
    await assentar();

    expect(screen.getByRole("heading", { level: 1, name: "Configurações" })).toBeInTheDocument();
    expect(document.querySelector(".proximo")).toBeNull();
  });

  it("C4 Ação prioritária do Topo Zen na ordem p1 → p4 (um caso por degrau): Ligar PIN, Fazer backup agora, Testar restauração, Salvar senha; sem pendência: silencioso", async () => {
    // Degrau p1: bloqueio desligado -> botão "Ligar PIN"
    estado.bloqueioAtivo = false;
    estado.ultimoBackup = new Date().toISOString();
    estado.testeOk = true;
    estado.senhaPdfFalta = false;

    montar();
    await assentar();

    const bannerP1 = document.querySelector(".proximo") as HTMLElement;
    expect(bannerP1).toBeInTheDocument();
    expect(within(bannerP1).getByText("Sem PIN ao abrir")).toBeInTheDocument();
    expect(within(bannerP1).getByRole("button", { name: "Ligar PIN" })).toBeInTheDocument();

    cleanup();

    // Degrau p2: sem backup recente -> botão "Fazer backup agora"
    estado.bloqueioAtivo = true;
    estado.ultimoBackup = null;
    estado.testeOk = true;
    estado.senhaPdfFalta = false;

    montar();
    await assentar();

    const bannerP2 = document.querySelector(".proximo") as HTMLElement;
    expect(bannerP2).toBeInTheDocument();
    expect(within(bannerP2).getByText("Sem backup hoje")).toBeInTheDocument();
    expect(within(bannerP2).getByRole("button", { name: "Fazer backup agora" })).toBeInTheDocument();

    cleanup();

    // Degrau p3: teste de backup pendente -> botão "Testar restauração"
    estado.bloqueioAtivo = true;
    estado.ultimoBackup = new Date().toISOString();
    estado.testeOk = false;
    estado.senhaPdfFalta = false;

    montar();
    await assentar();

    const bannerP3 = document.querySelector(".proximo") as HTMLElement;
    expect(bannerP3).toBeInTheDocument();
    expect(within(bannerP3).getByText("Backup nunca testado")).toBeInTheDocument();
    expect(within(bannerP3).getByRole("button", { name: "Testar restauração" })).toBeInTheDocument();

    cleanup();

    // Degrau p4: falta senha de fatura -> botão "Salvar senha"
    estado.bloqueioAtivo = true;
    estado.ultimoBackup = new Date().toISOString();
    estado.testeOk = true;
    estado.senhaPdfFalta = true;

    montar();
    await assentar();

    const bannerP4 = document.querySelector(".proximo") as HTMLElement;
    expect(bannerP4).toBeInTheDocument();
    expect(within(bannerP4).getByText("Fatura pede senha")).toBeInTheDocument();
    expect(within(bannerP4).getByRole("button", { name: "Salvar senha" })).toBeInTheDocument();

    cleanup();

    // Sem pendência: topo silencioso
    estado.bloqueioAtivo = true;
    estado.ultimoBackup = new Date().toISOString();
    estado.testeOk = true;
    estado.senhaPdfFalta = false;

    montar();
    await assentar();

    expect(document.querySelector(".proximo")).toBeNull();
  });

  it("C5 menu: ponto warn/ok decorativo (aria-hidden) à direita de Proteção, Backup e Arquivos e texto sr-only com separador só no warn; nenhum PlacarProtecao", async () => {
    // Estado com pendências: .dot.warn com aria-hidden="true" (sem aria-label) e nome acessível com ", precisa de atenção"
    estado.protecoesLigadas = 2;
    estado.testeOk = false;
    estado.senhaPdfFalta = true;

    montar();
    await assentar();

    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    const botaoProtecao = within(nav).getByRole("button", { name: "Proteção e PIN, precisa de atenção" });
    const botaoBackup = within(nav).getByRole("button", { name: "Backup, precisa de atenção" });
    const botaoArquivos = within(nav).getByRole("button", { name: "Arquivos e PDFs, precisa de atenção" });

    const dotWarnProt = botaoProtecao.querySelector(".dot.warn");
    expect(dotWarnProt).toBeInTheDocument();
    expect(dotWarnProt).toHaveAttribute("aria-hidden", "true");
    expect(dotWarnProt).not.toHaveAttribute("aria-label");

    const dotWarnBak = botaoBackup.querySelector(".dot.warn");
    expect(dotWarnBak).toBeInTheDocument();
    expect(dotWarnBak).toHaveAttribute("aria-hidden", "true");
    expect(dotWarnBak).not.toHaveAttribute("aria-label");

    const dotWarnArq = botaoArquivos.querySelector(".dot.warn");
    expect(dotWarnArq).toBeInTheDocument();
    expect(dotWarnArq).toHaveAttribute("aria-hidden", "true");
    expect(dotWarnArq).not.toHaveAttribute("aria-label");

    expect(document.querySelector(".placar-protecao")).toBeNull();
    expect(screen.queryByTestId("placar-protecao")).toBeNull();

    cleanup();

    // Estado resolvido: .dot.ok decorativo e nome acessível sem ", precisa de atenção"
    estado.protecoesLigadas = 6;
    estado.testeOk = true;
    estado.senhaPdfFalta = false;

    montar();
    await assentar();

    const navOk = screen.getByRole("navigation", { name: "Assuntos" });
    const botaoProtecaoOk = within(navOk).getByRole("button", { name: "Proteção e PIN" });
    const botaoBackupOk = within(navOk).getByRole("button", { name: "Backup" });
    const botaoArquivosOk = within(navOk).getByRole("button", { name: "Arquivos e PDFs" });

    const dotOkProt = botaoProtecaoOk.querySelector(".dot.ok");
    expect(dotOkProt).toBeInTheDocument();
    expect(dotOkProt).toHaveAttribute("aria-hidden", "true");
    expect(dotOkProt).not.toHaveAttribute("aria-label");

    const dotOkBak = botaoBackupOk.querySelector(".dot.ok");
    expect(dotOkBak).toBeInTheDocument();
    expect(dotOkBak).toHaveAttribute("aria-hidden", "true");
    expect(dotOkBak).not.toHaveAttribute("aria-label");

    const dotOkArq = botaoArquivosOk.querySelector(".dot.ok");
    expect(dotOkArq).toBeInTheDocument();
    expect(dotOkArq).toHaveAttribute("aria-hidden", "true");
    expect(dotOkArq).not.toHaveAttribute("aria-label");
  });

  it("C6 Sobre: uma linha «Versão» · «Build aberto agora.» · v<versão> · <data do build> em fonte mono", async () => {
    const user = userEvent.setup();
    montar();
    await assentar();

    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    const botaoSobre = within(nav).getByRole("button", { name: /^Sobre/ });
    await user.click(botaoSobre);
    await assentar();

    expect(screen.getByRole("heading", { level: 2, name: "Sobre" })).toBeInTheDocument();
    const linhaVersao = document.querySelector(".b-main .row") as HTMLElement;
    expect(linhaVersao).toBeInTheDocument();
    expect(linhaVersao.querySelector(".rl")?.textContent?.trim()).toBe("Versão");
    expect(linhaVersao.querySelector(".rd")?.textContent?.trim()).toBe("Build aberto agora.");
    const valor = linhaVersao.querySelector(".inf")?.textContent?.trim();
    expect(valor).toMatch(/^v\d+\.\d+\.\d+.*·/);
  });

  it("statusMap.backup considera backup desatualizado/ausente mesmo com testeOk=true e evita warn durante isPending", async () => {
    // 1. Sem backup feito (ultimoBackup = null) mesmo com testeOk = true => Backup precisa de atenção (.dot.warn)
    estado.protecoesLigadas = 6;
    estado.testeOk = true;
    estado.ultimoBackup = null;
    estado.senhaPdfFalta = false;

    montar();
    await assentar();

    const nav = screen.getByRole("navigation", { name: "Assuntos" });
    const botaoBackup = within(nav).getByRole("button", { name: /Backup/ });
    expect(botaoBackup.querySelector(".dot.warn")).toBeInTheDocument();
    expect(botaoBackup).toHaveAccessibleName("Backup, precisa de atenção");
    cleanup();

    // 2. Com queries pendentes (isPending), nenhum assunto exibe .dot.warn
    const clientePendente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { invokeCommand } = await import("@/lib/tauri");
    const implOriginal = vi.mocked(invokeCommand).getMockImplementation()!;
    vi.mocked(invokeCommand).mockImplementation(() => new Promise(() => {}));
    try {
      render(
        <QueryClientProvider client={clientePendente}>
          <MemoryRouter initialEntries={["/configuracoes"]}>
            <Configuracoes />
          </MemoryRouter>
        </QueryClientProvider>,
      );

      const navPendente = screen.getByRole("navigation", { name: "Assuntos" });
      expect(navPendente.querySelectorAll(".dot.warn")).toHaveLength(0);
    } finally {
      vi.mocked(invokeCommand).mockImplementation(implOriginal);
    }
  });
});
