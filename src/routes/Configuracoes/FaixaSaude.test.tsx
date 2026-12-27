import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackupStatus } from "@/types/configuracoes";
import type { AssuntoConfig } from "./ancoras";
import { FaixaSaude } from "./FaixaSaude";
import protecaoStatus from "@/test/fixtures/protecao-status.json";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock, invokeProtecao: invokeCommandMock }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => invokeCommandMock.mockReset());

const DEZ_DIAS_MS = 10 * 24 * 60 * 60 * 1000;

function setupDefaultMocks(statusBackup: BackupStatus, protecaoOverride = {}) {
  invokeCommandMock.mockImplementation((comando: string) => {
    if (comando === "backup_status") return Promise.resolve(statusBackup);
    if (comando === "extracao_status") return Promise.resolve({ ok: true, exe: "extrator.exe", versao: "1.0.0", senhaPdfFalta: false });
    if (comando === "seguranca_read") return Promise.resolve({ ativo: true, minutosAutoTrava: 15 });
    if (comando === "protecao_status") return Promise.resolve({ ...protecaoStatus, backupCifrado: { ultimoTesteEm: new Date().toISOString() }, ...protecaoOverride });
    if (comando === "app_get_root") return Promise.resolve({ root: "C:/Documentos", configured: true, discovered: true });
    return Promise.reject(new Error(`comando inesperado: ${comando}`));
  });
}

function renderFaixa(aoAbrir?: (assunto: AssuntoConfig, secao: string) => void) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <FaixaSaude aoAbrir={aoAbrir} />
    </QueryClientProvider>,
  );
}

describe("FaixaSaude (Topo Zen Opção 5)", () => {
  it("com backup desatualizado aparece 'Fazer backup agora' no Topo Zen", async () => {
    const antigo = new Date(Date.now() - DEZ_DIAS_MS).toISOString();
    setupDefaultMocks({ configurado: true, destino: "C:/Backups", ultimoBackup: antigo });
    renderFaixa();

    expect(await screen.findByRole("button", { name: "Fazer backup agora" })).toBeInTheDocument();
    expect(screen.getByText("Sem backup hoje")).toBeInTheDocument();
  });

  it("com backup em dia não aparece o botão de fazer backup", async () => {
    const recente = new Date().toISOString();
    setupDefaultMocks({ configurado: true, destino: "C:/Backups", ultimoBackup: recente });
    renderFaixa();

    // Sem pendências, Topo Zen fica limpo
    await screen.findByRole("button", { name: "Fazer backup agora" }).catch(() => {});
    expect(screen.queryByRole("button", { name: "Fazer backup agora" })).not.toBeInTheDocument();
    expect(screen.queryByText("Sem backup hoje")).not.toBeInTheDocument();
  });

  it("com PIN desligado exibe 'Ligar PIN' com prioridade máxima", async () => {
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "backup_status") return Promise.resolve({ configurado: true, destino: "C:/Backups", ultimoBackup: null });
      if (comando === "extracao_status") return Promise.resolve({ ok: true, senhaPdfFalta: false });
      if (comando === "seguranca_read") return Promise.resolve({ ativo: false, minutosAutoTrava: 15 });
      if (comando === "protecao_status") return Promise.resolve(protecaoStatus);
      if (comando === "app_get_root") return Promise.resolve({ root: "C:/Documentos" });
      return Promise.reject(new Error(`comando inesperado: ${comando}`));
    });
    renderFaixa();

    expect(await screen.findByRole("button", { name: "Ligar PIN" })).toBeInTheDocument();
    expect(screen.getByText("Sem PIN ao abrir")).toBeInTheDocument();
  });

  it("com teste de restauração vencido exibe 'Testar restauração'", async () => {
    setupDefaultMocks(
      { configurado: true, destino: "C:/Backups", ultimoBackup: new Date().toISOString() },
      { backupCifrado: { ultimoTesteEm: null } },
    );
    renderFaixa();

    expect(await screen.findByRole("button", { name: "Testar restauração" })).toBeInTheDocument();
    expect(screen.getByText("Backup nunca testado")).toBeInTheDocument();
  });

  it("clicar no botão aciona aoAbrir com o assunto e seção corretos", async () => {
    const antigo = new Date(Date.now() - DEZ_DIAS_MS).toISOString();
    setupDefaultMocks({ configurado: true, destino: "C:/Backups", ultimoBackup: antigo });
    const aoAbrir = vi.fn();
    renderFaixa(aoAbrir);

    const botao = await screen.findByRole("button", { name: "Fazer backup agora" });
    expect(botao.closest(".proximo")?.className).toContain("flex-wrap");
    fireEvent.click(botao);
    expect(aoAbrir).toHaveBeenCalledWith("backup", "backup");
  });

  it("com tudo certo renderiza silenciosamente (null)", async () => {
    setupDefaultMocks({ configurado: true, destino: "C:/Backups", ultimoBackup: new Date().toISOString() });
    const { container } = renderFaixa();

    // Aguarda resolução dos queries
    await new Promise((r) => setTimeout(r, 50));
    expect(container.querySelector(".proximo")).toBeNull();
  });

  it("INT-CFG-C8: não mostra pendência nem bg-cta enquanto queries estão isPending", () => {
    invokeCommandMock.mockImplementation(() => new Promise(() => {}));
    const { container } = renderFaixa();

    expect(container.querySelector(".proximo")).toBeNull();
    expect(screen.queryByRole("button", { name: "Ligar PIN" })).not.toBeInTheDocument();
  });

  it("INT-CFG-C8: quando seguranca_read falha e demais estão ok, não exibe falso 'Ligar PIN'", async () => {
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "backup_status") return Promise.resolve({ configurado: true, destino: "C:/Backups", ultimoBackup: new Date().toISOString() });
      if (comando === "extracao_status") return Promise.resolve({ ok: true, exe: "extrator.exe", versao: "1.0.0", senhaPdfFalta: false });
      if (comando === "seguranca_read") return Promise.reject(new Error("falha temporária"));
      if (comando === "protecao_status") return Promise.resolve({ ...protecaoStatus, backupCifrado: { ultimoTesteEm: new Date().toISOString() } });
      return Promise.reject(new Error(`comando inesperado: ${comando}`));
    });
    const { container } = renderFaixa();

    await new Promise((r) => setTimeout(r, 50));
    expect(container.querySelector(".proximo")).toBeNull();
    expect(screen.queryByRole("button", { name: "Ligar PIN" })).not.toBeInTheDocument();
  });
});
