import { describe, expect, it } from "vitest";

const { readFileSync } = (await import("node:fs" as string)) as { readFileSync(caminho: URL, codificacao: "utf8"): string };
const lerFonte = (relativo: string) => readFileSync(new URL(relativo, import.meta.url), "utf8");

describe("casca do app", () => {
  const shell = lerFonte("./AppShell.tsx");

  it("só o <main> rola, sem barra, com esmaecer e sem rolagem horizontal", () => {
    const main = shell.match(/<main className="([^"]+)"/)?.[1] ?? "";
    expect(main).toContain("overflow-y-auto");
    expect(main).toContain("overflow-x-clip");
    expect(main).toContain("overscroll-contain");
    expect(main).toContain("fade-rolagem");
    expect(main).toContain("scroll-smooth");
  });

  it("a janela aceita os tamanhos dos layouts de encaixe (terço e quarto de tela)", () => {
    const conf = JSON.parse(lerFonte("../../../src-tauri/tauri.conf.json")) as {
      app: { windows: { minWidth: number; minHeight: number }[] };
    };
    expect(conf.app.windows[0].minWidth).toBeLessThanOrEqual(640);
    expect(conf.app.windows[0].minHeight).toBeLessThanOrEqual(480);
  });

  it("casca usa barra horizontal H1 na Titlebar sem barra lateral no AppShell", () => {
    expect(shell).toContain("PeriodoVisaoGeralProvider");
    expect(shell).not.toContain("<Sidebar");

    const titlebar = lerFonte("./Titlebar.tsx");
    expect(titlebar).toContain("min-h-11.5");
    expect(titlebar).toContain("bg-bg-window");
    expect(titlebar).toContain('aria-label="Abas"');
  });

  it("Orçamentos usa a margem única e cresce com o conteúdo", () => {
    const fonte = lerFonte("../../routes/Orcamentos/Orcamentos.tsx");
    expect(fonte).toMatch(/className="pagina flex min-h-full flex-col"/);
    expect(fonte).not.toMatch(/className="flex h-full flex-col p-6"/);
  });

  it("Calculadoras usa a margem única e mantém a rolagem por dentro das abas", () => {
    const fonte = lerFonte("../../routes/Calculadoras/Calculadoras.tsx");
    expect(fonte).toMatch(/className="pagina flex h-full flex-col overflow-hidden"/);
    expect(fonte).not.toContain("px-6 pt-4 pb-6");
  });

  it("Configurações: grupos de controles quebram linha em janela estreita (zoom alto não corta botão)", () => {
    const linha = lerFonte("../../routes/Configuracoes/SecaoConfig.tsx");
    expect(linha).toContain('<div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">');
    expect(linha).not.toContain('<div className="flex shrink-0 items-center gap-2">');

    const senhas = lerFonte("../../routes/Configuracoes/SecaoSenhasPdf.tsx");
    expect(senhas).toContain('className="flex flex-wrap items-center gap-2"');
    expect(senhas).not.toContain('className="flex items-center gap-2"');

    const bloqueio = lerFonte("../../routes/Configuracoes/SecaoBloqueio.tsx");
    expect(bloqueio).toContain('className="flex flex-wrap items-center gap-2"');
    expect(bloqueio).not.toContain('className="flex items-center gap-2"');
  });

  it("Configurações a 200 %: abas, botão de rótulo longo e textos mono quebram linha", () => {
    const abas = lerFonte("../../routes/Configuracoes/MenuAssuntos.tsx").match(/aria-label="Assuntos"[\s\S]*?className="([^"]+)"/)?.[1] ?? "";
    expect(abas).toContain("flex-wrap");
    expect(abas).toContain("gap-0.5");

    const botao = lerFonte("../../routes/Configuracoes/SecaoConfig.tsx").match(/const BOTAO_BASE =\s*"([^"]+)"/)?.[1] ?? "";
    for (const classe of ["min-h-8", "max-w-full", "whitespace-normal", "text-center"]) expect(botao).toContain(classe);
    expect(botao).not.toMatch(/(^|\s)h-8(\s|$)/);

    expect(lerFonte("../../routes/Configuracoes/SecaoPastaDocumentos.tsx")).toContain('<span className="font-mono wrap-anywhere">');
    expect(lerFonte("../../routes/Configuracoes/SecaoBackup.tsx")).toContain('className="font-mono text-xs text-fg-muted wrap-anywhere"');
  });
});
