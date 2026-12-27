import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { limparDesfazerPendente, oferecerDesfazer, useCtrlZDaProtecao } from "@/lib/desfazerProtecao";
import type { BackupItem, BackupStatus } from "@/types/configuracoes";
import { SecaoBackup } from "./SecaoBackup";
import { formatarTamanho, MaisOpcoes } from "./SecaoConfig";

const { invokeCommandMock, toastMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  toastMock: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({ toast: toastMock }));

afterEach(() => {
  invokeCommandMock.mockReset();
  toastMock.success.mockReset();
  toastMock.error.mockReset();
  toastMock.dismiss.mockReset();
  limparDesfazerPendente();
});

const DEZ_DIAS_MS = 10 * 24 * 60 * 60 * 1000;

const BACKUP_EXEMPLO: BackupItem = {
  nome: "planejador_backup_20261009_1200.db",
  data: "2026-10-09T12:00:00",
  tamanho: 1024 * 512, // 512 KB
  tipo: "diario",
  valido: true,
};

function renderSecao(
  statusInicial: BackupStatus,
  backupsIniciais: BackupItem[] = [BACKUP_EXEMPLO],
  segurancaInicial = { ativo: false, exportarPedePin: false, minutosAutoTrava: 10 },
  parte: "basico" | "avancado" = "basico",
) {
  let status = statusInicial;
  const backups = backupsIniciais;
  invokeCommandMock.mockImplementation((comando: string) => {
    if (comando === "backup_status") return Promise.resolve(status);
    if (comando === "backup_executar") {
      status = { ...status, ultimoBackup: new Date().toISOString() };
      return Promise.resolve(status);
    }
    if (comando === "backup_listar") return Promise.resolve(backups);
    if (comando === "backup_restaurar") return Promise.resolve();
    if (comando === "seguranca_read") return Promise.resolve(segurancaInicial);
    return Promise.reject(new Error(`comando inesperado: ${comando}`));
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(["seguranca"], segurancaInicial);
  return render(
    <QueryClientProvider client={queryClient}>
      <SecaoBackup parte={parte} />
    </QueryClientProvider>,
  );
}

/** Elementos focáveis pelo Tab do navegador, em ordem de DOM. */
function tabbaveis(): HTMLElement[] {
  const seletor = "a[href], button, input, select, textarea, summary, [tabindex]";
  return Array.from(document.body.querySelectorAll<HTMLElement>(seletor)).filter(
    (el) => !el.hasAttribute("disabled") && el.getAttribute("tabindex") !== "-1",
  );
}

/** Tab / Shift+Tab simulando a navegação nativa do navegador. */
function tab(voltar = false) {
  const lista = tabbaveis();
  const ativo = document.activeElement as HTMLElement;
  let proximo: HTMLElement | undefined;
  if (lista.includes(ativo)) {
    const atual = lista.indexOf(ativo);
    proximo = voltar ? lista[atual <= 0 ? lista.length - 1 : atual - 1] : lista[(atual + 1) % lista.length];
  } else {
    const depois = (el: HTMLElement) => Boolean(ativo.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
    proximo = voltar ? [...lista].reverse().find((el) => !depois(el)) : lista.find(depois);
  }
  const alvo = proximo;
  if (alvo) alvo.focus();
}

describe("SecaoBackup", () => {
  it("não repete o aviso de backup desatualizado (só a faixa de saúde avisa)", async () => {
    const antigo = new Date(Date.now() - DEZ_DIAS_MS).toISOString();
    renderSecao({ configurado: true, destino: "C:/Backups", ultimoBackup: antigo });
    expect(await screen.findByText("Último backup")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("");
    expect(screen.queryByText(/desatualizado|sem backup há/i)).not.toBeInTheDocument();
  });

  it("fazer backup agora grava a cópia e mostra a data", async () => {
    renderSecao({ configurado: true, destino: "C:/Backups", ultimoBackup: null });
    await screen.findByText("Nenhum backup feito ainda");

    fireEvent.click(screen.getByRole("button", { name: "Fazer backup agora" }));

    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("backup_executar"));
    expect(await screen.findByText("Último backup")).toBeInTheDocument();
    expect(screen.queryByText("Nenhum backup feito ainda")).not.toBeInTheDocument();
  });

  it("usa o status devolvido pelo backup sem reler do backend", async () => {
    renderSecao({ configurado: true, destino: "C:/Backups", ultimoBackup: null });
    await screen.findByText("Nenhum backup feito ainda");

    fireEvent.click(screen.getByRole("button", { name: "Fazer backup agora" }));

    await screen.findByText("Último backup");
    expect(invokeCommandMock.mock.calls.filter(([comando]) => comando === "backup_status")).toHaveLength(1);
  });

  it("avisa quando não consegue ler o status em vez de mostrar a pasta padrão", async () => {
    invokeCommandMock.mockRejectedValue("banco indisponível");
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <SecaoBackup parte="basico" />
      </QueryClientProvider>,
    );

    expect((await screen.findAllByText(/Não foi possível ler esta configuração/))[0]).toBeInTheDocument();
  });

  it("fluxo de teclado: Tab chega ao botão, Enter abre a confirmação, Esc fecha, foco volta ao botão", async () => {
    renderSecao({ configurado: true, destino: "C:/Backups", ultimoBackup: null }, [BACKUP_EXEMPLO], undefined, "avancado");
    fireEvent.click(await screen.findByRole("button", { name: "Restaurar…" }));
    await screen.findByRole("button", { name: "Restaurar este backup" });

    // Tab navega até o botão "Restaurar este backup"
    while (document.activeElement !== screen.getByRole("button", { name: "Restaurar este backup" })) {
      tab();
    }
    expect(screen.getByRole("button", { name: "Restaurar este backup" })).toHaveFocus();

    // Enter abre a confirmação
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(
      screen.getByText("O app reinicia. O estado atual fica guardado em Backups/pre-restauracao."),
    ).toBeInTheDocument();

    // Esc fecha e o foco volta ao botão de restaurar
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(
      screen.queryByText("O app reinicia. O estado atual fica guardado em Backups/pre-restauracao."),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Restaurar este backup" })).toHaveFocus();
  });

  it("Esc fora da confirmação (em outro controle) não a fecha", async () => {
    renderSecao({ configurado: true, destino: "C:/Backups", ultimoBackup: null }, [BACKUP_EXEMPLO], undefined, "avancado");
    fireEvent.click(await screen.findByRole("button", { name: "Restaurar…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Restaurar este backup" }));

    fireEvent.keyDown(screen.getByRole("button", { name: "Exportar" }), { key: "Escape" });

    expect(screen.getByRole("button", { name: "Restaurar agora" })).toBeInTheDocument();
  });

  it("confirmar restauração chama backup_restaurar com o nome do arquivo", async () => {
    renderSecao({ configurado: true, destino: "C:/Backups", ultimoBackup: null }, [BACKUP_EXEMPLO], undefined, "avancado");
    fireEvent.click(await screen.findByRole("button", { name: "Restaurar…" }));
    const btnRestaurar = await screen.findByRole("button", { name: "Restaurar este backup" });

    fireEvent.click(btnRestaurar);
    expect(
      screen.getByText("O app reinicia. O estado atual fica guardado em Backups/pre-restauracao."),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Restaurar agora" }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("backup_restaurar", {
        nome: "planejador_backup_20261009_1200.db",
      }),
    );
  });

  it("mostra rótulo 'Cópia extra', avisos persistentes e pasta configurada", async () => {
    renderSecao({
      configurado: true,
      destino: "C:/Backups",
      extra: "D:/OneDrive/Backups",
      ultimoBackup: null,
      backupErro: "espaço em disco insuficiente",
      extraErro: "pendrive desconectado",
    });

    expect(await screen.findByText("D:/OneDrive/Backups")).toBeInTheDocument();
    expect(screen.getByText("Cópia extra")).toBeInTheDocument();
    expect(screen.getByText("Uma segunda cópia em OneDrive ou pendrive.")).toBeInTheDocument();
    expect(screen.getByText("Falha no backup automático")).toBeInTheDocument();
    expect(screen.getByText("espaço em disco insuficiente")).toBeInTheDocument();
    // O alerta fica acima do botão: a instrução nomeia o botão em vez de apontar "acima".
    expect(screen.getByText(/pelo botão "Fazer backup agora"/)).toBeInTheDocument();
    expect(screen.queryByText(/botão acima/)).not.toBeInTheDocument();
    expect(screen.getByText("Falha na cópia extra")).toBeInTheDocument();
    expect(screen.getByText("pendrive desconectado")).toBeInTheDocument();
  });

  it("lista backups exibindo data, tipo, tamanho e marcação de inválido", async () => {
    const backups: BackupItem[] = [
      {
        nome: "planejador_backup_20261009_1200.db",
        data: "2026-10-09T12:00:00",
        tamanho: 1024 * 256, // 256 KB
        tipo: "diario",
        valido: true,
      },
      {
        nome: "planejador_backup_20261008_1000.db",
        data: "2026-10-08T10:00:00",
        tamanho: 1024 * 1024 * 2, // 2.0 MB
        tipo: "pre-migracao",
        valido: false,
      },
    ];
    renderSecao({ configurado: true, destino: "C:/Backups", ultimoBackup: null }, backups, undefined, "avancado");
    fireEvent.click(await screen.findByRole("button", { name: "Restaurar…" }));

    expect(await screen.findByText("Diário")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ver 1 backup anterior" }));
    expect(screen.getByText(/256 KB/)).toBeInTheDocument();
    expect(screen.getByText("Pré-migração")).toBeInTheDocument();
    expect(screen.getByText(/2,0 MB/)).toBeInTheDocument();
    expect(screen.getByText("Inválido")).toBeInTheDocument();

    const botoes = screen.getAllByRole("button", { name: "Restaurar este backup" });
    expect(botoes[0]).toBeEnabled();
    expect(botoes[1]).toBeDisabled();
  });

  it("mostra só o backup mais recente; os anteriores ficam agrupados atrás de um botão", async () => {
    const backups: BackupItem[] = [
      { ...BACKUP_EXEMPLO, nome: "planejador_backup_20261010_1343.db", data: "2026-10-10T13:43:00" },
      { ...BACKUP_EXEMPLO, nome: "planejador_backup_20261010_0854.db", data: "2026-10-10T08:54:00" },
      { ...BACKUP_EXEMPLO, nome: "planejador_backup_20261009_1256.db", data: "2026-10-09T12:56:00" },
    ];
    renderSecao({ configurado: true, destino: "C:/Backups", ultimoBackup: null }, backups, undefined, "avancado");
    fireEvent.click(await screen.findByRole("button", { name: "Restaurar…" }));

    expect(await screen.findByText(/planejador_backup_20261010_1343\.db/)).toBeInTheDocument();
    expect(screen.queryByText(/planejador_backup_20261010_0854\.db/)).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Restaurar este backup" })).toHaveLength(1);

    const alternar = screen.getByRole("button", { name: "Ver 2 backups anteriores" });
    expect(alternar).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(alternar);

    expect(alternar).toHaveAttribute("aria-expanded", "true");
    expect(alternar).toHaveAccessibleName("Ocultar backups anteriores");
    expect(screen.getByText(/planejador_backup_20261009_1256\.db/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Restaurar este backup" })).toHaveLength(3);

    fireEvent.click(alternar);
    expect(screen.getAllByRole("button", { name: "Restaurar este backup" })).toHaveLength(1);
  });

  it("com um backup só, não mostra o botão de anteriores", async () => {
    renderSecao({ configurado: true, destino: "C:/Backups", ultimoBackup: null }, [BACKUP_EXEMPLO], undefined, "avancado");
    fireEvent.click(await screen.findByRole("button", { name: "Restaurar…" }));
    await screen.findByRole("button", { name: "Restaurar este backup" });
    expect(screen.queryByRole("button", { name: /anterior/ })).not.toBeInTheDocument();
  });

  it("sem cópia extra, mostra a descrição padrão de Cópia extra", async () => {
    renderSecao({ configurado: false, destino: "C:/dados/backups", ultimoBackup: new Date().toISOString() });

    expect(await screen.findByText("Cópia extra")).toBeInTheDocument();
    expect(screen.getByText("Uma segunda cópia em OneDrive ou pendrive.")).toBeInTheDocument();
  });

  it("com cópia extra, exibe o caminho da pasta configurada", async () => {
    renderSecao({ configurado: true, destino: "C:/dados/backups", extra: "D:/OneDrive", ultimoBackup: null });

    expect(await screen.findByText("D:/OneDrive")).toBeInTheDocument();
    expect(screen.getByText("Cópia extra")).toBeInTheDocument();
  });

  it("backup inválido não abre a confirmação nem chama o backend", async () => {
    renderSecao({ configurado: true, destino: "C:/Backups", ultimoBackup: null }, [{ ...BACKUP_EXEMPLO, valido: false }], undefined, "avancado");
    fireEvent.click(await screen.findByRole("button", { name: "Restaurar…" }));
    const botao = await screen.findByRole("button", { name: "Restaurar este backup" });

    expect(botao).toBeDisabled();
    fireEvent.click(botao);

    expect(screen.queryByRole("button", { name: "Restaurar agora" })).not.toBeInTheDocument();
    expect(invokeCommandMock).not.toHaveBeenCalledWith("backup_restaurar", expect.anything());
  });

  it("com uma restauração em voo, outro backup não abre a confirmação nem chama o backend de novo", async () => {
    const anterior: BackupItem = { ...BACKUP_EXEMPLO, nome: "planejador_backup_20261008_1200.db", data: "2026-10-08T12:00:00" };
    renderSecao({ configurado: true, destino: "C:/Backups", ultimoBackup: null }, [BACKUP_EXEMPLO, anterior], undefined, "avancado");
    fireEvent.click(await screen.findByRole("button", { name: "Restaurar…" }));
    const base = invokeCommandMock.getMockImplementation()!;
    // O app reinicia no fim da restauração: a promessa nunca resolve enquanto a tela existe.
    invokeCommandMock.mockImplementation((comando: string, ...resto: unknown[]) =>
      comando === "backup_restaurar" ? new Promise(() => {}) : base(comando, ...resto),
    );

    fireEvent.click(await screen.findByRole("button", { name: "Restaurar este backup" }));
    fireEvent.click(screen.getByRole("button", { name: "Restaurar agora" }));
    await screen.findByRole("button", { name: "Restaurando…" });

    fireEvent.click(screen.getByRole("button", { name: "Ver 1 backup anterior" }));
    // O primeiro item está em confirmação: o único "Restaurar este backup" à vista é o do anterior.
    fireEvent.click(screen.getByRole("button", { name: "Restaurar este backup" }));

    expect(screen.queryAllByRole("button", { name: "Restaurar agora" })).toHaveLength(0);
    expect(invokeCommandMock.mock.calls.filter(([c]) => c === "backup_restaurar")).toHaveLength(1);
  });

  it("restaurar um backup de pré-restauração manda o nome inteiro com a subpasta", async () => {
    const nome = "pre-restauracao/20261009_1430/planejador.db";
    renderSecao(
      { configurado: true, destino: "C:/Backups", ultimoBackup: null },
      [{ ...BACKUP_EXEMPLO, nome, tipo: "pre-restauracao" }],
      undefined,
      "avancado",
    );
    fireEvent.click(await screen.findByRole("button", { name: "Restaurar…" }));

    fireEvent.click(await screen.findByRole("button", { name: "Restaurar este backup" }));
    fireEvent.click(screen.getByRole("button", { name: "Restaurar agora" }));

    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("backup_restaurar", { nome }));
  });

  it("com PIN ligado, clicar em Restaurar agora abre o diálogo e não chama backup_restaurar antes de digitar; confirmar chama com nome e pin", async () => {
    const user = userEvent.setup();
    renderSecao(
      { configurado: true, destino: "C:/Backups", ultimoBackup: null },
      [BACKUP_EXEMPLO],
      { ativo: true, exportarPedePin: false, minutosAutoTrava: 10 },
      "avancado",
    );
    await user.click(await screen.findByRole("button", { name: "Restaurar…" }));

    const btnRestaurar = await screen.findByRole("button", { name: "Restaurar este backup" });
    await user.click(btnRestaurar);

    const btnRestaurarAgora = screen.getByRole("button", { name: "Restaurar agora" });
    await user.click(btnRestaurarAgora);

    expect(await screen.findByRole("heading", { name: "Digite o PIN para restaurar" })).toBeInTheDocument();
    expect(invokeCommandMock).not.toHaveBeenCalledWith("backup_restaurar", expect.anything());

    const campoPin = screen.getByLabelText("PIN");
    await user.type(campoPin, "4321");
    await user.click(screen.getByRole("button", { name: "Restaurar" }));

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("backup_restaurar", {
        nome: "planejador_backup_20261009_1200.db",
        pin: "4321",
      }),
    );
  });

  it("com PIN ligado e erro no PIN, mantém o diálogo aberto exibindo o erro retornado pelo backend", async () => {
    const user = userEvent.setup();
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "backup_status") return Promise.resolve({ configurado: true, destino: "C:/Backups", ultimoBackup: null });
      if (comando === "backup_listar") return Promise.resolve([BACKUP_EXEMPLO]);
      if (comando === "backup_restaurar") return Promise.reject(new Error("PIN incorreto. Digite de novo."));
      if (comando === "seguranca_read") return Promise.resolve({ ativo: true, exportarPedePin: false, minutosAutoTrava: 10 });
      return Promise.reject(new Error(`comando inesperado: ${comando}`));
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["seguranca"], { ativo: true, exportarPedePin: false, minutosAutoTrava: 10 });
    render(
      <QueryClientProvider client={queryClient}>
        <SecaoBackup parte="avancado" />
      </QueryClientProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "Restaurar…" }));

    const btnRestaurar = await screen.findByRole("button", { name: "Restaurar este backup" });
    await user.click(btnRestaurar);
    await user.click(screen.getByRole("button", { name: "Restaurar agora" }));

    expect(await screen.findByRole("heading", { name: "Digite o PIN para restaurar" })).toBeInTheDocument();

    const campoPin = screen.getByLabelText("PIN");
    await user.type(campoPin, "9999");
    await user.click(screen.getByRole("button", { name: "Restaurar" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("PIN incorreto. Digite de novo.");
    expect(screen.getByRole("heading", { name: "Digite o PIN para restaurar" })).toBeInTheDocument();
  });

  it("sem PIN ligado, backup_restaurar é chamado direto com nome e nenhum diálogo aparece", async () => {
    const user = userEvent.setup();
    renderSecao(
      { configurado: true, destino: "C:/Backups", ultimoBackup: null },
      [BACKUP_EXEMPLO],
      { ativo: false, exportarPedePin: false, minutosAutoTrava: 10 },
      "avancado",
    );
    await user.click(await screen.findByRole("button", { name: "Restaurar…" }));

    const btnRestaurar = await screen.findByRole("button", { name: "Restaurar este backup" });
    await user.click(btnRestaurar);
    await user.click(screen.getByRole("button", { name: "Restaurar agora" }));

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("backup_restaurar", {
        nome: "planejador_backup_20261009_1200.db",
      }),
    );
    expect(screen.queryByRole("heading", { name: /Digite o PIN/ })).not.toBeInTheDocument();
  });

  it("com PIN ligado, Esc no diálogo de PIN fecha o diálogo e não restaura", async () => {
    const user = userEvent.setup();
    renderSecao(
      { configurado: true, destino: "C:/Backups", ultimoBackup: null },
      [BACKUP_EXEMPLO],
      { ativo: true, exportarPedePin: false, minutosAutoTrava: 10 },
      "avancado",
    );
    await user.click(await screen.findByRole("button", { name: "Restaurar…" }));

    const btnRestaurar = await screen.findByRole("button", { name: "Restaurar este backup" });
    await user.click(btnRestaurar);
    await user.click(screen.getByRole("button", { name: "Restaurar agora" }));

    expect(await screen.findByRole("heading", { name: "Digite o PIN para restaurar" })).toBeInTheDocument();

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("heading", { name: "Digite o PIN para restaurar" })).not.toBeInTheDocument();
    expect(invokeCommandMock).not.toHaveBeenCalledWith("backup_restaurar", expect.anything());
  });

  it("falha em backup_executar exibe toast de erro", async () => {
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "backup_status") return Promise.resolve({ configurado: true, destino: "C:/Backups", ultimoBackup: null });
      if (comando === "backup_listar") return Promise.resolve([BACKUP_EXEMPLO]);
      if (comando === "backup_executar") return Promise.reject(new Error("espaço insuficiente em disco"));
      if (comando === "seguranca_read") return Promise.resolve({ ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
      return Promise.reject(new Error(`comando inesperado: ${comando}`));
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["seguranca"], { ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
    render(
      <QueryClientProvider client={queryClient}>
        <SecaoBackup parte="basico" />
      </QueryClientProvider>,
    );

    const btnFazerBackup = await screen.findByRole("button", { name: "Fazer backup agora" });
    fireEvent.click(btnFazerBackup);

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Não foi possível fazer backup: espaço insuficiente em disco",
        expect.objectContaining({ duration: Infinity, closeButton: true }),
      ),
    );
  });

  it("sem PIN ligado, falha em backup_restaurar exibe toast de erro", async () => {
    const user = userEvent.setup();
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "backup_status") return Promise.resolve({ configurado: true, destino: "C:/Backups", ultimoBackup: null });
      if (comando === "backup_listar") return Promise.resolve([BACKUP_EXEMPLO]);
      if (comando === "backup_restaurar") return Promise.reject(new Error("arquivo de backup corrompido"));
      if (comando === "seguranca_read") return Promise.resolve({ ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
      return Promise.reject(new Error(`comando inesperado: ${comando}`));
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["seguranca"], { ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
    render(
      <QueryClientProvider client={queryClient}>
        <SecaoBackup parte="avancado" />
      </QueryClientProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "Restaurar…" }));

    const btnRestaurar = await screen.findByRole("button", { name: "Restaurar este backup" });
    await user.click(btnRestaurar);
    await user.click(screen.getByRole("button", { name: "Restaurar agora" }));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Não foi possível restaurar o backup: arquivo de backup corrompido",
        expect.objectContaining({ duration: Infinity, closeButton: true }),
      ),
    );
  });

  it("escolher cópia extra pela primeira vez atualiza mesmo se o caminho coincidir com o texto de destino", async () => {
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "backup_status") return Promise.resolve({ configurado: false, destino: "C:/Backups", extra: null, ultimoBackup: null });
      if (comando === "backup_listar") return Promise.resolve([BACKUP_EXEMPLO]);
      if (comando === "backup_escolher_destino") return Promise.resolve({ configurado: true, destino: "C:/Backups", extra: "C:/Backups", ultimoBackup: null });
      if (comando === "seguranca_read") return Promise.resolve({ ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
      return Promise.reject(new Error(`comando inesperado: ${comando}`));
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["seguranca"], { ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
    render(
      <QueryClientProvider client={queryClient}>
        <SecaoBackup parte="basico" />
      </QueryClientProvider>,
    );

    const btnEscolher = await screen.findByRole("button", { name: "Escolher pasta…" });
    fireEvent.click(btnEscolher);

    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith("Pasta de cópia extra atualizada.", expect.objectContaining({ duration: 2000 })),
    );
  });

  it("escolher pasta de cópia extra com sucesso avisa sobre pasta extra", async () => {
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "backup_status") return Promise.resolve({ configurado: true, destino: "C:/Backups", extra: null, ultimoBackup: null });
      if (comando === "backup_listar") return Promise.resolve([BACKUP_EXEMPLO]);
      if (comando === "backup_escolher_destino") return Promise.resolve({ configurado: true, destino: "C:/Backups", extra: "E:/Pendrive", ultimoBackup: null });
      if (comando === "seguranca_read") return Promise.resolve({ ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
      return Promise.reject(new Error(`comando inesperado: ${comando}`));
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["seguranca"], { ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
    render(
      <QueryClientProvider client={queryClient}>
        <SecaoBackup parte="basico" />
      </QueryClientProvider>,
    );

    const btnEscolher = await screen.findByRole("button", { name: "Escolher pasta…" });
    fireEvent.click(btnEscolher);

    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith("Pasta de cópia extra atualizada.", expect.objectContaining({ duration: 2000 })),
    );
  });

  it("(B-CFG-19) cancelar ou repetir pasta extra igual não dispara falso aviso de pasta atualizada e dá feedback neutro", async () => {
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "backup_status") return Promise.resolve({ configurado: true, destino: "C:/Backups", extra: "E:/Pendrive", ultimoBackup: null });
      if (comando === "backup_listar") return Promise.resolve([BACKUP_EXEMPLO]);
      if (comando === "backup_escolher_destino") return Promise.resolve({ configurado: true, destino: "C:/Backups", extra: "E:/Pendrive", ultimoBackup: null });
      if (comando === "seguranca_read") return Promise.resolve({ ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
      return Promise.reject(new Error(`comando inesperado: ${comando}`));
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["seguranca"], { ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
    render(
      <QueryClientProvider client={queryClient}>
        <SecaoBackup parte="basico" />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("E:/Pendrive")).toBeInTheDocument();
    const btnEscolher = screen.getByRole("button", { name: "Escolher pasta…" });
    fireEvent.click(btnEscolher);

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Pasta de cópia extra mantida sem alterações."),
    );
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("(B-CFG-19) cancelar sem pasta extra prévia informa neutramente que nenhuma pasta foi selecionada", async () => {
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "backup_status") return Promise.resolve({ configurado: false, destino: "C:/Backups", extra: null, ultimoBackup: null });
      if (comando === "backup_listar") return Promise.resolve([BACKUP_EXEMPLO]);
      if (comando === "backup_escolher_destino") return Promise.resolve({ configurado: false, destino: "C:/Backups", extra: null, ultimoBackup: null });
      if (comando === "seguranca_read") return Promise.resolve({ ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
      return Promise.reject(new Error(`comando inesperado: ${comando}`));
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["seguranca"], { ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
    render(
      <QueryClientProvider client={queryClient}>
        <SecaoBackup parte="basico" />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Nenhum backup feito ainda")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Escolher pasta…" }));

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Nenhuma pasta selecionada."));
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("falha ao escolher pasta de backup exibe toast de erro", async () => {
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "backup_status") return Promise.resolve({ configurado: true, destino: "C:/Backups", extra: null, ultimoBackup: null });
      if (comando === "backup_listar") return Promise.resolve([BACKUP_EXEMPLO]);
      if (comando === "backup_escolher_destino") return Promise.reject(new Error("janela de diálogo fechada com erro"));
      if (comando === "seguranca_read") return Promise.resolve({ ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
      return Promise.reject(new Error(`comando inesperado: ${comando}`));
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["seguranca"], { ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
    render(
      <QueryClientProvider client={queryClient}>
        <SecaoBackup parte="basico" />
      </QueryClientProvider>,
    );

    const btnEscolher = await screen.findByRole("button", { name: "Escolher pasta…" });
    fireEvent.click(btnEscolher);

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Não foi possível escolher a pasta de backup: janela de diálogo fechada com erro",
        expect.objectContaining({ duration: Infinity, closeButton: true }),
      ),
    );
  });

  it("parte='basico' não dispara backup_listar", async () => {
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "backup_status") return Promise.resolve({ configurado: true, destino: "C:/Backups", ultimoBackup: null });
      if (comando === "backup_listar") return Promise.resolve([BACKUP_EXEMPLO]);
      return Promise.resolve(null);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <SecaoBackup parte="basico" />
      </QueryClientProvider>,
    );

    await screen.findByText("Nenhum backup feito ainda");
    expect(invokeCommandMock).not.toHaveBeenCalledWith("backup_listar");
  });

  it("parte='avancado' só dispara backup_listar ao expandir 'Restaurar…' e não cria ticks de 60s", async () => {
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "backup_status") return Promise.resolve({ configurado: true, destino: "C:/Backups", ultimoBackup: null });
      if (comando === "backup_listar") return Promise.resolve([BACKUP_EXEMPLO]);
      if (comando === "seguranca_read") return Promise.resolve({ ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
      return Promise.resolve(null);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["seguranca"], { ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
    render(
      <QueryClientProvider client={queryClient}>
        <SecaoBackup parte="avancado" />
      </QueryClientProvider>,
    );

    const botaoRestaurar = await screen.findByRole("button", { name: "Restaurar…" });
    expect(invokeCommandMock).not.toHaveBeenCalledWith("backup_listar");
    expect(setIntervalSpy.mock.calls.filter(([, ms]) => ms === 60_000)).toHaveLength(0);
    setIntervalSpy.mockRestore();

    fireEvent.click(botaoRestaurar);
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("backup_listar"));
    expect(await screen.findByRole("button", { name: "Restaurar este backup" })).toBeInTheDocument();
  });

  it("exibe 'Backup nunca testado' quando ultimoTesteEm é null (B-CFG-14)", async () => {
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "backup_status") return Promise.resolve({ configurado: true, destino: "C:/Backups", extra: null, ultimoBackup: null });
      if (comando === "protecao_status")
        return Promise.resolve({
          totalCamadas: 8,
          camadasLigadas: 2,
          backupCifrado: { ultimoTesteEm: null, validoParaBancoCifrado: false },
        });
      if (comando === "seguranca_read") return Promise.resolve({ ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
      return Promise.resolve(null);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <SecaoBackup parte="basico" />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Backup nunca testado")).toBeInTheDocument();
    expect(screen.queryByText(/O último teste vence em/)).not.toBeInTheDocument();
  });

  it("(B2-CFG-2) falha em backup_restaurar com PIN limpa variables e MutationCache no finally", async () => {
    const user = userEvent.setup();
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "backup_status") return Promise.resolve({ configurado: true, destino: "C:/Backups", ultimoBackup: null });
      if (comando === "backup_listar") return Promise.resolve([BACKUP_EXEMPLO]);
      if (comando === "backup_restaurar") return Promise.reject(new Error("arquivo de backup corrompido"));
      if (comando === "seguranca_read") return Promise.resolve({ ativo: true, exportarPedePin: false, minutosAutoTrava: 10 });
      return Promise.reject(new Error(`comando inesperado: ${comando}`));
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["seguranca"], { ativo: true, exportarPedePin: false, minutosAutoTrava: 10 });
    render(
      <QueryClientProvider client={queryClient}>
        <SecaoBackup parte="avancado" />
      </QueryClientProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "Restaurar…" }));

    await user.click(await screen.findByRole("button", { name: "Restaurar este backup" }));
    await user.click(screen.getByRole("button", { name: "Restaurar agora" }));

    expect(await screen.findByRole("heading", { name: "Digite o PIN para restaurar" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("PIN"), "4321");
    await user.click(screen.getByRole("button", { name: "Restaurar" }));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Não foi possível restaurar o backup: arquivo de backup corrompido",
        expect.objectContaining({ duration: Infinity, closeButton: true }),
      ),
    );
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toHaveLength(0));
  });

  it("(INT-CFG-B5) Restaurar agora usa estilo destrutivo e não bg-cta", async () => {
    renderSecao({ configurado: true, destino: "C:/Backups", ultimoBackup: null }, [BACKUP_EXEMPLO], undefined, "avancado");
    fireEvent.click(await screen.findByRole("button", { name: "Restaurar…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Restaurar este backup" }));

    const botao = screen.getByRole("button", { name: "Restaurar agora" });
    expect(botao.className).not.toContain("bg-cta");
    expect(botao.className).toContain("text-negative");
  });

  it("(INT-CFG-B6) botões de backup em voo atualizam nome acessível (WCAG 2.5.3) e expõem aria-busy", async () => {
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "backup_status") return Promise.resolve({ configurado: true, destino: "C:/Backups", extra: null, ultimoBackup: null });
      if (comando === "backup_executar") return new Promise(() => {});
      if (comando === "backup_escolher_destino") return new Promise(() => {});
      if (comando === "seguranca_read") return Promise.resolve({ ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
      return Promise.resolve(null);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <SecaoBackup parte="basico" />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Fazer backup agora" }));
    const fazendo = await screen.findByRole("button", { name: "Fazendo backup…" });
    expect(fazendo).toHaveAttribute("aria-busy", "true");

    fireEvent.click(screen.getByRole("button", { name: "Escolher pasta…" }));
    const abrindo = await screen.findByRole("button", { name: "Abrindo…" });
    expect(abrindo).toHaveAttribute("aria-busy", "true");
  });

  it("(INT-CFG-B7) restauração em voo bloqueia Esc no mesmo tick e expõe aria-busy e aria-disabled", async () => {
    renderSecao({ configurado: true, destino: "C:/Backups", ultimoBackup: null }, [BACKUP_EXEMPLO], undefined, "avancado");
    fireEvent.click(await screen.findByRole("button", { name: "Restaurar…" }));
    const base = invokeCommandMock.getMockImplementation()!;
    invokeCommandMock.mockImplementation((comando: string, ...resto: unknown[]) =>
      comando === "backup_restaurar" ? new Promise(() => {}) : base(comando, ...resto),
    );

    fireEvent.click(await screen.findByRole("button", { name: "Restaurar este backup" }));
    const btnRestaurarAgora = screen.getByRole("button", { name: "Restaurar agora" });
    fireEvent.click(btnRestaurarAgora);
    fireEvent.keyDown(btnRestaurarAgora, { key: "Escape" });

    expect(
      screen.getByText("O app reinicia. O estado atual fica guardado em Backups/pre-restauracao."),
    ).toBeInTheDocument();
    const restaurando = await screen.findByRole("button", { name: "Restaurando…" });
    expect(restaurando).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Cancelar" })).toHaveAttribute("aria-disabled", "true");
  });

  it("(INT-CFG-B8) Enter com repeat ou defaultPrevented em Restaurar este backup não abre confirmação", async () => {
    renderSecao({ configurado: true, destino: "C:/Backups", ultimoBackup: null }, [BACKUP_EXEMPLO], undefined, "avancado");
    fireEvent.click(await screen.findByRole("button", { name: "Restaurar…" }));
    const botao = await screen.findByRole("button", { name: "Restaurar este backup" });

    fireEvent.keyDown(botao, { key: "Enter", repeat: true });
    expect(screen.queryByRole("button", { name: "Restaurar agora" })).not.toBeInTheDocument();

    const eventoPrevented = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    eventoPrevented.preventDefault();
    botao.dispatchEvent(eventoPrevented);
    expect(screen.queryByRole("button", { name: "Restaurar agora" })).not.toBeInTheDocument();
  });

  it("(INT-CFG-B9) painel Restaurar… expõe aria-controls e Esc interno fecha devolvendo foco sem vazar ao pai", async () => {
    const escNoPai = vi.fn();
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "backup_status") return Promise.resolve({ configurado: true, destino: "C:/Backups", ultimoBackup: null });
      if (comando === "backup_listar") return Promise.resolve([BACKUP_EXEMPLO]);
      if (comando === "seguranca_read") return Promise.resolve({ ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
      return Promise.resolve(null);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <div onKeyDown={(e) => { if (e.key === "Escape") escNoPai(); }}>
          <SecaoBackup parte="avancado" />
        </div>
      </QueryClientProvider>,
    );

    const gatilho = await screen.findByRole("button", { name: "Restaurar…" });
    fireEvent.click(gatilho);
    const idPainel = gatilho.getAttribute("aria-controls");
    expect(idPainel).toBeTruthy();
    expect(document.getElementById(idPainel!)).toBeInTheDocument();

    const btnItem = await screen.findByRole("button", { name: "Restaurar este backup" });
    btnItem.focus();
    fireEvent.keyDown(btnItem, { key: "Escape" });

    expect(gatilho).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "Restaurar este backup" })).not.toBeInTheDocument();
    expect(gatilho).toHaveFocus();
    expect(escNoPai).not.toHaveBeenCalled();
  });

  it("(INT-CFG-B15) live region de cópia extra já nasce montada vazia e atualiza in-place; Carregando backups tem role=status", async () => {
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "backup_status") return Promise.resolve({ configurado: false, destino: "C:/Backups", extra: null, ultimoBackup: null });
      if (comando === "backup_escolher_destino") return Promise.resolve({ configurado: false, destino: "C:/Backups", extra: null, ultimoBackup: null });
      if (comando === "backup_listar") return new Promise(() => {});
      if (comando === "seguranca_read") return Promise.resolve({ ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
      return Promise.resolve(null);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={queryClient}>
        <SecaoBackup parte="basico" />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Nenhum backup feito ainda")).toBeInTheDocument();
    const liveRegionInicial = screen.getByRole("status");
    expect(liveRegionInicial).toHaveTextContent("");

    fireEvent.click(screen.getByRole("button", { name: "Escolher pasta…" }));
    await waitFor(() => expect(liveRegionInicial).toHaveTextContent("Nenhuma pasta selecionada."));
    expect(screen.getByRole("status")).toBe(liveRegionInicial);
    unmount();

    render(
      <QueryClientProvider client={queryClient}>
        <SecaoBackup parte="avancado" />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Restaurar…" }));
    expect(screen.getByRole("status")).toHaveTextContent("Carregando backups…");
  });

  it("(INT-CFG-B16) confirmação inline de restauração isola Ctrl+Z da pilha de proteção", async () => {
    function OuvinteCtrlZ() {
      useCtrlZDaProtecao(true);
      return null;
    }
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "backup_status") return Promise.resolve({ configurado: true, destino: "C:/Backups", ultimoBackup: null });
      if (comando === "backup_listar") return Promise.resolve([BACKUP_EXEMPLO]);
      if (comando === "seguranca_read") return Promise.resolve({ ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
      return Promise.resolve(null);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <OuvinteCtrlZ />
        <SecaoBackup parte="avancado" />
      </QueryClientProvider>,
    );

    const desfazer = vi.fn();
    oferecerDesfazer("Mudança", desfazer);

    fireEvent.click(await screen.findByRole("button", { name: "Restaurar…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Restaurar este backup" }));
    const btnCancelar = screen.getByRole("button", { name: "Cancelar" });
    btnCancelar.focus();
    fireEvent.keyDown(btnCancelar, { key: "z", ctrlKey: true });

    expect(desfazer).not.toHaveBeenCalled();
  });

  it("VIS-CFG-S5+S6+S7: remove divide-y duplicado, usa tokens text-selo e max-w-48 e padroniza banners de alerta", async () => {
    const antigo = { ...BACKUP_EXEMPLO, nome: "planejador_backup_20261008_1200.db", data: "2026-10-08T12:00:00", valido: false };
    renderSecao(
      {
        configurado: true,
        destino: "C:/Backups",
        extra: "D:/OneDrive/Backups",
        ultimoBackup: null,
        backupErro: "espaço insuficiente",
        extraErro: "pendrive desconectado",
      },
      [BACKUP_EXEMPLO, antigo],
      undefined,
      "basico",
    );

    const caminhoExtra = await screen.findByText("D:/OneDrive/Backups");
    expect(caminhoExtra).toHaveClass("max-w-48");
    expect(caminhoExtra.className).not.toContain("max-w-[200px]");

    const alertas = screen.getAllByRole("alert");
    expect(alertas).toHaveLength(2);
    expect(alertas[0]).toHaveClass("rounded-lg", "border", "border-negative/30", "px-3", "py-2", "mb-2", "text-xs");
    expect(alertas[1]).toHaveClass("rounded-lg", "border", "border-warning/30", "px-3", "py-2", "mb-2", "text-xs");

    renderSecao({ configurado: true, destino: "C:/Backups", ultimoBackup: null }, [BACKUP_EXEMPLO, antigo], undefined, "avancado");
    fireEvent.click(await screen.findByRole("button", { name: "Restaurar…" }));
    const btnAnteriores = await screen.findByRole("button", { name: "Ver 1 backup anterior" });
    fireEvent.click(btnAnteriores);

    const listaAnteriores = document.getElementById(btnAnteriores.getAttribute("aria-controls")!)!;
    expect(listaAnteriores.className).not.toContain("divide-y");

    const selosDiario = screen.getAllByText("Diário");
    const seloInvalido = screen.getByText("Inválido");
    expect(selosDiario.length).toBeGreaterThanOrEqual(1);
    for (const selo of selosDiario) {
      expect(selo).toHaveClass("text-selo");
      expect(selo.className).not.toContain("text-[11px]");
    }
    expect(seloInvalido).toHaveClass("text-selo");
    expect(seloInvalido.className).not.toContain("text-[11px]");
  });

  it("B-CFG-3: Esc durante restauração em andamento no painel Restaurar não vaza para MaisOpcoes", async () => {
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "backup_status") return Promise.resolve({ configurado: true, destino: "C:/Backups", ultimoBackup: null });
      if (comando === "backup_listar") return Promise.resolve([BACKUP_EXEMPLO]);
      if (comando === "backup_restaurar") return new Promise(() => {});
      if (comando === "seguranca_read") return Promise.resolve({ ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
      return Promise.resolve(null);
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["seguranca"], { ativo: false, exportarPedePin: false, minutosAutoTrava: 10 });
    render(
      <QueryClientProvider client={queryClient}>
        <MaisOpcoes n={2}>
          <SecaoBackup parte="avancado" />
        </MaisOpcoes>
      </QueryClientProvider>,
    );

    const btnMais = screen.getByRole("button", { name: /Mais opções \(2\)/ });
    fireEvent.click(btnMais);

    fireEvent.click(await screen.findByRole("button", { name: "Restaurar…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Restaurar este backup" }));
    const btnAgora = screen.getByRole("button", { name: "Restaurar agora" });
    fireEvent.click(btnAgora);

    const btnRestaurando = await screen.findByRole("button", { name: "Restaurando…" });
    fireEvent.keyDown(btnRestaurando, { key: "Escape" });

    expect(btnMais).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Restaurando…" })).toBeInTheDocument();
  });

  it("B-CFG-4: com seguranca?.ativo undefined no cache, recusa do backend pedindo PIN abre PedirPinDialog", async () => {
    const user = userEvent.setup();
    let chamadasRestaurar = 0;
    invokeCommandMock.mockImplementation((comando: string, args?: { nome: string; pin?: string }) => {
      if (comando === "backup_status") return Promise.resolve({ configurado: true, destino: "C:/Backups", ultimoBackup: null });
      if (comando === "backup_listar") return Promise.resolve([BACKUP_EXEMPLO]);
      if (comando === "seguranca_read") return new Promise(() => {});
      if (comando === "backup_restaurar") {
        chamadasRestaurar++;
        if (chamadasRestaurar === 1 && !args?.pin) {
          return Promise.reject(new Error("Digite o PIN para restaurar."));
        }
        return Promise.resolve();
      }
      return Promise.reject(new Error(`comando inesperado: ${comando}`));
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <SecaoBackup parte="avancado" />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "Restaurar…" }));
    await user.click(await screen.findByRole("button", { name: "Restaurar este backup" }));
    await user.click(screen.getByRole("button", { name: "Restaurar agora" }));

    expect(await screen.findByRole("heading", { name: "Digite o PIN para restaurar" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("PIN"), "4321");
    await user.click(screen.getByRole("button", { name: "Restaurar" }));

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("backup_restaurar", {
        nome: "planejador_backup_20261009_1200.db",
        pin: "4321",
      }),
    );
  });

  it("B-CFG-5: pluraliza corretamente '1 dia' vs 'N dias' na validade do teste de restauração", async () => {
    vi.useFakeTimers();
    try {
      const agora = new Date(2026, 9, 10, 12, 0, 0);
      vi.setSystemTime(agora);
      // 6 dias atrás -> vence em 1 dia
      const seisDiasAtras = new Date(agora.getTime() - 6 * 24 * 60 * 60 * 1000).toISOString();
      invokeCommandMock.mockImplementation((comando: string) => {
        if (comando === "backup_status") return Promise.resolve({ configurado: true, destino: "C:/Backups", ultimoBackup: null });
        return Promise.resolve(null);
      });

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      queryClient.setQueryData(["protecao", "status"], {
        totalCamadas: 8,
        camadasLigadas: 2,
        backupCifrado: { ultimoTesteEm: seisDiasAtras, validoParaBancoCifrado: true },
      });
      const { unmount } = render(
        <QueryClientProvider client={queryClient}>
          <SecaoBackup parte="basico" />
        </QueryClientProvider>,
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText("O último teste vence em 1 dia.")).toBeInTheDocument();
      unmount();

      // 4 dias atrás -> vence em 3 dias
      const quatroDiasAtras = new Date(agora.getTime() - 4 * 24 * 60 * 60 * 1000).toISOString();
      const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      qc2.setQueryData(["protecao", "status"], {
        totalCamadas: 8,
        camadasLigadas: 2,
        backupCifrado: { ultimoTesteEm: quatroDiasAtras, validoParaBancoCifrado: true },
      });
      render(
        <QueryClientProvider client={qc2}>
          <SecaoBackup parte="basico" />
        </QueryClientProvider>,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText("O último teste vence em 3 dias.")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("formatarTamanho", () => {
  it.each([
    [0, "0 B"],
    [1023, "1023 B"],
    [1024, "1 KB"],
    [8192, "8 KB"],
    [1_048_575, "1024 KB"],
    [1_048_576, "1,0 MB"],
    [2 * 1024 * 1024 + 512 * 1024, "2,5 MB"],
  ])("%i bytes → %s", (bytes, texto) => {
    expect(formatarTamanho(bytes)).toBe(texto);
  });
});
