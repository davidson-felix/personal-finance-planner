import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { definirOculto, MASCARA_OCULTA } from "@/lib/privacidade";
import { BarraComposicao } from "./BarraComposicao";

afterEach(() => {
  act(() => definirOculto(false));
});

describe("BarraComposicao", () => {
  it("exibe os valores, percentuais e respeita a região acessível", () => {
    render(
      <BarraComposicao
        titulo="Composição do saldo"
        segmentos={[
          { rotulo: "Seu aporte", valorCentavos: 12_000_000, cor: "serie-2" },
          { rotulo: "Juros compostos", valorCentavos: 24_000_000, cor: "serie-1" },
        ]}
      />,
    );
    const regiao = screen.getByRole("region", { name: "Composição do saldo" });
    expect(regiao).toHaveTextContent(/Seu aporte:.*120\.000,00.*\(33%\)/);
    expect(regiao).toHaveTextContent(/Juros compostos:.*240\.000,00.*\(67%\)/);
  });

  it("com «Mostrar valores» desligado, mascara valores em dinheiro sem NaN", () => {
    render(
      <BarraComposicao
        titulo="Composição do saldo"
        segmentos={[
          { rotulo: "Seu aporte", valorCentavos: 0, cor: "serie-2" },
          { rotulo: "Juros compostos", valorCentavos: 0, cor: "serie-1" },
        ]}
      />,
    );
    expect(screen.queryByText(/NaN/)).toBeNull();
    act(() => definirOculto(true));
    expect(screen.queryByText(/R\$/)).toBeNull();
    expect(screen.getAllByText(MASCARA_OCULTA)).toHaveLength(2);
  });

  it("percentuais com total positivo sempre somam 100% mesmo em empates decimais (0,5% + 99,5%)", () => {
    render(
      <BarraComposicao
        titulo="Progresso"
        segmentos={[
          { rotulo: "Parte A", valorCentavos: 50, cor: "serie-1" },
          { rotulo: "Parte B", valorCentavos: 9_950, cor: "serie-2" },
        ]}
      />,
    );
    const regiao = screen.getByRole("region", { name: "Progresso" });
    const matches = [...regiao.textContent!.matchAll(/\((\d+)%\)/g)].map((m) => Number(m[1]));
    expect(matches.reduce((acc, n) => acc + n, 0)).toBe(100);
  });
});
