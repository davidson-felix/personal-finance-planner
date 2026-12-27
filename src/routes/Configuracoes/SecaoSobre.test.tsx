import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { INFO_BUILD, rotuloVersao } from "@/lib/versao";
import { SecaoSobre } from "./SecaoSobre";

describe("SecaoSobre", () => {
  it("mostra a versão e a data do build em execução", () => {
    const [ano, mes, dia] = INFO_BUILD.dataIso.slice(0, 10).split("-");
    const esperado = `${rotuloVersao(INFO_BUILD)} · ${dia}/${mes}/${ano}`;

    render(<SecaoSobre parte="basico" />);

    expect(screen.getByText("Versão")).toBeInTheDocument();
    expect(screen.getByText("Build aberto agora.")).toBeInTheDocument();
    expect(screen.getByText(esperado)).toBeInTheDocument();
  });
});
