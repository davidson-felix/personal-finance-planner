import { describe, expect, it } from "vitest";
import { caminhoMarcadorTicker } from "./tickerBandeiras";

describe("caminhoMarcadorTicker", () => {
  it("código de país vira bandeira e emblema próprio vira marcador", () => {
    expect(caminhoMarcadorTicker({ rotulo: "PETR4", marcador: "BRL" })).toBe("/bandeiras/BRL.svg");
    expect(caminhoMarcadorTicker({ rotulo: "Bitcoin", marcador: "BTC" })).toBe("/marcadores/BTC.svg");
    expect(caminhoMarcadorTicker({ rotulo: "ETH", marcador: "CRIPTO" })).toBe("/marcadores/CRIPTO.svg");
  });

  it("marcador fora do formato de código não monta caminho e cai na tabela por rótulo", () => {
    expect(caminhoMarcadorTicker({ rotulo: "Dólar", marcador: "../x" })).toBe("/bandeiras/USD.svg");
    expect(caminhoMarcadorTicker({ rotulo: "PETR4", marcador: "BRL?x" })).toBeNull();
    expect(caminhoMarcadorTicker({ rotulo: "PETR4", marcador: "%2e%2e" })).toBeNull();
  });
});
