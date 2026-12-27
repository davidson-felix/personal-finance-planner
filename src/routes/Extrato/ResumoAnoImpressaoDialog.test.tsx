import { act, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { definirOculto } from "@/lib/privacidade";
import type { TotalMes } from "@/types/domain";
import { ResumoAnoImpressaoDialog } from "./ResumoAnoImpressaoDialog";

const PADRAO_DINHEIRO = /R\$\s?\d|\d{1,3}(\.\d{3})*,\d{2}/;

const DADOS: Record<string, TotalMes> = {
  JAN: { total: 300_00, contas: 2, pendentes: 0, porCategoria: { Moradia: 200_00, Energia: 100_00 } },
  FEV: { total: 100_00, contas: 2, pendentes: 1, porCategoria: { Moradia: 100_00 } },
  MAR: { total: 0, contas: 0, pendentes: 0, porCategoria: {} },
};

function renderizar(dados: Record<string, TotalMes> | undefined = DADOS) {
  render(<ResumoAnoImpressaoDialog ano="2026" dados={dados} open onOpenChange={() => {}} />);
  return screen.getByRole("dialog", { name: "Imprimir — 2026" });
}

describe("ResumoAnoImpressaoDialog", () => {
  afterEach(() => {
    act(() => definirOculto(false));
  });

  it("mostra o gasto no ano, a média e as categorias com total, parte e média por mês", () => {
    const dialogo = renderizar();
    expect(within(dialogo).getByRole("heading", { name: "Resumo de 2026" })).toBeInTheDocument();
    expect(within(dialogo).getByText(/Gasto no ano/)).toHaveTextContent(/400,00/);
    expect(within(dialogo).getByText(/Média por mês/)).toHaveTextContent(/200,00/);

    const categorias = within(dialogo).getByRole("table", { name: "Gasto por categoria" });
    const linhas = within(categorias).getAllByRole("row").slice(1);
    expect(linhas.map((l) => l.textContent)).toEqual([
      expect.stringMatching(/^Moradia.*300,00.*75%.*150,00/),
      expect.stringMatching(/^Energia.*100,00.*25%.*50,00/),
    ]);
  });

  it("lista só os meses com conta, com as contas sem valor, e fecha com o total", () => {
    const dialogo = renderizar();
    const meses = within(dialogo).getByRole("table", { name: "Gasto por mês" });
    const linhas = within(meses).getAllByRole("row").slice(1);
    expect(linhas.map((l) => l.textContent)).toEqual([
      expect.stringMatching(/^Janeiro.*300,00.*2.*—/),
      expect.stringMatching(/^Fevereiro.*100,00.*2.*1/),
      expect.stringMatching(/^Total.*400,00.*4.*1/),
    ]);
  });

  it("ano sem conta diz que não há nada, sem tabelas", () => {
    const dialogo = renderizar({});
    expect(within(dialogo).getByText("Nenhuma conta com valor neste ano.")).toBeInTheDocument();
    expect(within(dialogo).queryByRole("table")).not.toBeInTheDocument();
  });

  it("com a privacidade ligada nenhum valor aparece", () => {
    const dialogo = renderizar();
    expect(dialogo.textContent).toMatch(PADRAO_DINHEIRO);
    act(() => definirOculto(true));
    expect(dialogo.textContent).not.toMatch(PADRAO_DINHEIRO);
  });

  it("INT-EX-D8: prévia de impressão é região focável e todos os th têm scope=col", () => {
    const dialogo = renderizar();
    const regiao = within(dialogo).getByRole("region", { name: "Prévia de impressão" });
    expect(regiao).toHaveAttribute("tabindex", "0");

    const headers = within(dialogo).getAllByRole("columnheader");
    expect(headers).toHaveLength(8);
    for (const th of headers) {
      expect(th).toHaveAttribute("scope", "col");
    }
  });
});
