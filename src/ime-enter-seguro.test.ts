import { describe, expect, it } from "vitest";

const { readFileSync } = (await import("node:fs" as string)) as {
  readFileSync(caminho: URL, codificacao: "utf8"): string;
};

/**
 * Todo Enter que dispara ação precisa ignorar o Enter que só fecha a composição do IME
 * (japonês, chinês, coreano): `isComposing` ou `keyCode === 229`. Sem isso, escolher o
 * caractere já grava, confirma ou envia o campo (modern-web-guidance, `ime-safe-enter-submit`).
 * Fica de fora o Enter + Espaço que só abre o detalhe de uma linha (`role="button"`).
 */
const ARQUIVOS: ReadonlyArray<readonly [string, number]> = [
  ["components/receitas/ItemReceitaAConfirmar.tsx", 1],
  ["routes/Calculadoras/CampoComAlavanca.tsx", 1],
  ["routes/Calculadoras/CampoNumerico.tsx", 1],
  ["routes/Calculadoras/RecentesCampos.tsx", 1],
  ["routes/Configuracoes/SecaoBackup.tsx", 1],
  ["routes/Extrato/Anotacoes/FormNovaConta.tsx", 1],
  ["routes/Orcamentos/CampoMeta.tsx", 1],
  ["routes/Orcamentos/RendaExtra.tsx", 1],
  ["routes/Orcamentos/TopoOrcamento.tsx", 1],
  ["routes/VisaoGeral/CartaoReceitaRecebida.tsx", 1],
  ["routes/VisaoGeral/ConferenciaEmLote.tsx", 2],
  ["routes/VisaoGeral/PainelCaixaEntrada.tsx", 1],
];

const JANELA_DE_LINHAS = 6;

describe("Enter seguro contra IME", () => {
  it.each(ARQUIVOS)("%s: todo Enter de ação confere isComposing e 229 (%i ponto(s))", (arquivo, esperados) => {
    const linhas = readFileSync(new URL(`./${arquivo}`, import.meta.url), "utf8").split("\n");
    const enters = linhas
      .map((texto, indice) => ({ texto, indice }))
      .filter(({ texto }) => /key === "Enter"(?! \|\| e\.key === " ")/.test(texto));

    expect(enters).toHaveLength(esperados);
    const semGuarda = enters
      .filter(({ indice }) => {
        const trecho = linhas.slice(indice, indice + JANELA_DE_LINHAS + 1).join("\n");
        return !(/isComposing/.test(trecho) && /229/.test(trecho));
      })
      .map(({ indice }) => `${arquivo}:${indice + 1}`);
    expect(semGuarda).toEqual([]);
  });
});
