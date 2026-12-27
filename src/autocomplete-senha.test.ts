import { describe, expect, it } from "vitest";

const { readFileSync } = (await import("node:fs" as string)) as {
  readFileSync(caminho: URL, codificacao: "utf8"): string;
};

/** Trechos `<Input … />` do arquivo que são campo de senha (`type="password"` ou `type={… ? "text" : "password"}`). */
function camposDeSenha(arquivo: string): string[] {
  const codigo = readFileSync(new URL(`./${arquivo}`, import.meta.url), "utf8");
  return (codigo.match(/<Input[\s\S]*?\/>/g) ?? []).filter((campo) =>
    /(?:type="password"|type=\{[^}]*"password"[^}]*\})/.test(campo),
  );
}

describe("autoComplete dos campos de senha e PIN", () => {
  it("Bloqueio: o campo de senha da tela de bloqueio é current-password", () => {
    const campo = camposDeSenha("routes/Bloqueio/Bloqueio.tsx").find((c) => c.includes("id={idCampo}"));
    expect(campo, "Input id={idCampo} type=password não encontrado").toBeDefined();
    expect(campo).toContain('autoComplete="current-password"');
  });

  it("Senhas de PDF: a senha nova do emissor é new-password", () => {
    const campos = camposDeSenha("routes/Configuracoes/SecaoSenhasPdf.tsx").filter((c) => c.includes("Nova senha de"));
    expect(campos).toHaveLength(1);
    expect(campos[0]).toContain('autoComplete="new-password"');
    expect(campos[0]).not.toContain('autoComplete="off"');
  });

  // PIN não é senha de site: com current-password o WebView2 oferece salvá-lo.
  it.each([
    "routes/Configuracoes/ModalApagarCopiasClaras.tsx",
    "routes/Configuracoes/ModalCifrarBanco.tsx",
    "routes/Configuracoes/PinInline.tsx",
  ])("%s: o campo de PIN continua autoComplete=off", (arquivo) => {
    const campos = camposDeSenha(arquivo);
    expect(campos.length).toBeGreaterThan(0);
    for (const campo of campos) expect(campo).toContain('autoComplete="off"');
  });
});
