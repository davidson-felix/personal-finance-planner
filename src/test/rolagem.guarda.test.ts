import { describe, expect, it } from "vitest";

const fs = (await import("node:fs" as string)) as {
  readdirSync(c: URL, o: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
  readFileSync(c: URL, e: "utf8"): string;
};
const RAIZ = new URL("../", import.meta.url);

function fontes(pasta: URL): URL[] {
  return fs.readdirSync(pasta, { withFileTypes: true }).flatMap((e) => {
    const alvo = new URL(e.name + (e.isDirectory() ? "/" : ""), pasta);
    if (e.isDirectory()) return fontes(alvo);
    return /\.tsx$/.test(e.name) && !/\.test\.tsx$/.test(e.name) ? [alvo] : [];
  });
}
const ARQUIVOS = fontes(RAIZ).map((u) => ({ caminho: u.pathname.split("/src/")[1], texto: fs.readFileSync(u, "utf8") }));

/** Rolagem VERTICAL interna que precisa existir (e fica invisível): listas virtualizadas, diálogos, menus e o <main>. */
const PERMITIDOS_Y = new Set([
  "components/layout/AppShell.tsx",
  "components/layout/AtalhosGlobais.tsx", // diálogo «?» com 29 atalhos precisa rolar em janela mínima / zoom alto
  "components/ui/command.tsx",
  "components/ui/select.tsx",
  "components/charts/GraficoSimulacao.tsx",
  "routes/Extrato/Extrato.tsx",
  "routes/Extrato/FiltrosExtrato.tsx",
  "routes/Extrato/EditarContaDialog.tsx",
  "routes/Extrato/RelatorioImpressaoDialog.tsx",
  "routes/Extrato/ResumoAnoImpressaoDialog.tsx", // prévia do resumo do ano, mesmo molde do relatório do mês
  "routes/Calculadoras/Calculadoras.tsx",
  "routes/Calculadoras/Recentes.tsx",
  "routes/Carteira/NovoAtivoDialog.tsx",
  "routes/Configuracoes/ModalResumoIA.tsx",
  "routes/Bloqueio/Bloqueio.tsx",
  "routes/Bloqueio/ErroBloqueio.tsx",
  "routes/VisaoGeral/ConferenciaEmLote.tsx", // lista de conferência em lote de contracheques de pagamento
  "routes/VisaoGeral/PainelCaixaEntrada.tsx", // lista dos últimos 30 organizados, dentro do painel
]);

describe("guarda de rolagem", () => {
  it("nenhum componente rola na horizontal nem usa overflow-auto (que inclui o eixo X)", () => {
    const culpados = ARQUIVOS.filter((a) => /overflow-(x-auto|x-scroll|scroll|auto)\b/.test(a.texto)).map((a) => a.caminho);
    expect(culpados).toEqual([]);
  });

  it("rolagem vertical interna só nos lugares permitidos", () => {
    const culpados = ARQUIVOS.filter((a) => /overflow-y-(auto|scroll)\b/.test(a.texto) && !PERMITIDOS_Y.has(a.caminho)).map(
      (a) => a.caminho,
    );
    expect(culpados).toEqual([]);
  });

  it("toda rolagem vertical interna tem o eixo X cortado junto", () => {
    const sem = ARQUIVOS.filter(
      (a) => PERMITIDOS_Y.has(a.caminho) && /overflow-y-(auto|scroll)/.test(a.texto) && !/overflow-x-(clip|hidden)/.test(a.texto),
    ).map((a) => a.caminho);
    // command.tsx e select.tsx já trazem overflow-x-hidden; AppShell traz overflow-x-clip.
    expect(sem).toEqual([]);
  });
});
