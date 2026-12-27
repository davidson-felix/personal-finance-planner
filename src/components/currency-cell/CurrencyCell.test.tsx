import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CurrencyCell } from "./CurrencyCell";

describe("CurrencyCell", () => {
  it("mostra travessão quando o valor é null, nunca R$ 0,00", () => {
    render(<CurrencyCell centavos={null} />);

    expect(screen.getByText("—")).toBeInTheDocument();
    expect(screen.queryByText(/R\$/)).not.toBeInTheDocument();
  });

  it("formata centavos positivos em BRL", () => {
    render(<CurrencyCell centavos={531_040} />);

    expect(screen.getByText("R$ 5.310,40")).toBeInTheDocument();
  });

  it("mostra R$ 0,00 quando o valor é zero (conta anulada), não travessão", () => {
    render(<CurrencyCell centavos={0} />);

    expect(screen.getByText("R$ 0,00")).toBeInTheDocument();
  });
});
