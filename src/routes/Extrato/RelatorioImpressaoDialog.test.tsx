import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ContaSaida } from "@/types/domain";
import { RelatorioImpressaoDialog } from "./RelatorioImpressaoDialog";

function mockConta(parcial: Partial<ContaSaida>): ContaSaida {
  return {
    id: "c1",
    entidadeChave: null,
    entidadeNome: "Entidade",
    categoria: "Geral",
    competenciaAno: "2026",
    competenciaMes: "MAI",
    competenciaOrigem: "pasta",
    parcela: null,
    arquivos: [],
    valorFinal: 10000,
    previstoCentavos: null,
    vencimento: "2026-05-20",
    descontoValor: null,
    descontoAte: null,
    origem: null,
    consolidado: false,
    valoresDivergentes: false,
    confiancaBaixa: false,
    observacao: null,
    observacaoManual: null,
    statusManual: null,
    naoClassificado: false,
    avulso: false,
    ...parcial,
  };
}

describe("RelatorioImpressaoDialog", () => {
  it("renderiza tabela de impressão com coluna Categoria, status em 4 estados e tfoot com totais", () => {
    const contas: ContaSaida[] = [
      mockConta({
        id: "c-paga",
        entidadeNome: "Luz",
        categoria: "Energia",
        vencimento: "2026-05-10",
        valorFinal: 15000,
        statusManual: "pago",
      }),
      mockConta({
        id: "c-vencida",
        entidadeNome: "Internet",
        categoria: "Telecom",
        vencimento: "2026-01-05",
        valorFinal: 10000,
        statusManual: null,
      }),
      mockConta({
        id: "c-pendente",
        entidadeNome: "Condomínio",
        categoria: "Moradia",
        vencimento: "2026-12-20",
        valorFinal: 30000,
        statusManual: null,
      }),
    ];

    render(
      <RelatorioImpressaoDialog
        ano="2026"
        mes="MAI"
        contas={contas}
        open={true}
        onOpenChange={() => {}}
        hoje={new Date("2026-05-15")}
      />,
    );

    expect(screen.getByRole("columnheader", { name: "Entidade" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Categoria" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Vencimento" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Valor" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Status" })).toBeInTheDocument();

    expect(screen.getByText("Energia")).toBeInTheDocument();
    expect(screen.getByText("Telecom")).toBeInTheDocument();
    expect(screen.getByText("Moradia")).toBeInTheDocument();

    expect(screen.getAllByText("Pago")).toHaveLength(2);
    expect(screen.getByText("Vencida")).toBeInTheDocument();
    expect(screen.getByText("Pendente")).toBeInTheDocument();

    expect(screen.getByText("Total")).toBeInTheDocument();
    expect(screen.getByText(/550,00/)).toBeInTheDocument();
    expect(screen.getAllByText(/150,00/)).toHaveLength(2);
    expect(screen.getByText(/400,00/)).toBeInTheDocument();
  });

  it("conta sem valorFinal mas com faixa vigente mostra o valor da faixa, o mesmo do total", () => {
    const contas: ContaSaida[] = [
      mockConta({
        id: "c-faixa",
        entidadeNome: "Gás",
        valorFinal: null,
        vencimento: "2026-05-10",
        faixas: [{ ate: null, valorCentavos: 10000, tipo: "encargo" }],
      }),
    ];

    render(
      <RelatorioImpressaoDialog
        ano="2026"
        mes="MAI"
        contas={contas}
        open={true}
        onOpenChange={() => {}}
        hoje={new Date("2026-05-15")}
      />,
    );

    // A linha da conta (não só os totais do rodapé) mostra o valor da faixa.
    const linha = screen.getByText("Gás").closest("tr");
    expect(linha).toHaveTextContent(/100,00/);
  });

  it("conta com origem anulada recebe rótulo Cancelada e não exibe status Pendente nem Vencida", () => {
    const contas: ContaSaida[] = [
      mockConta({
        id: "c-anulada",
        entidadeNome: "Fatura Cancelada",
        vencimento: "2026-01-01",
        origem: "anulada",
        valorFinal: 0,
      }),
    ];

    render(
      <RelatorioImpressaoDialog
        ano="2026"
        mes="MAI"
        contas={contas}
        open={true}
        onOpenChange={() => {}}
        hoje={new Date("2026-05-15")}
      />,
    );

    expect(screen.getByText("Cancelada")).toBeInTheDocument();
    expect(screen.queryByText("Vencida")).not.toBeInTheDocument();
    expect(screen.queryByText("Pendente")).not.toBeInTheDocument();
  });

  it("INT-EX-D8: prévia de impressão é região focável e tabela tem nome acessível e th com scope=col", () => {
    render(
      <RelatorioImpressaoDialog
        ano="2026"
        mes="MAI"
        contas={[mockConta({})]}
        open={true}
        onOpenChange={() => {}}
        hoje={new Date("2026-05-15")}
      />,
    );

    const regiao = screen.getByRole("region", { name: "Prévia de impressão" });
    expect(regiao).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("table", { name: "Contas do mês" })).toBeInTheDocument();

    const headers = screen.getAllByRole("columnheader");
    expect(headers).toHaveLength(5);
    for (const th of headers) {
      expect(th).toHaveAttribute("scope", "col");
    }
  });
});
