import { describe, expect, it } from "vitest";
import statusExemplo from "@/test/fixtures/protecao-status.json";
import type { ProtecaoStatusDto } from "@/types/protecao";
import { aplicarAlternancia, aplicarInatividade, nomeDaNuvem, validadeDoTeste } from "./protecao";

const status = () => structuredClone(statusExemplo) as ProtecaoStatusDto;
const AGORA = new Date("2026-01-15T12:00:00.000Z");

describe("aplicarAlternancia (resposta otimista)", () => {
  it("ligar sobe o placar em 1 e troca só aquela camada", () => {
    const antes = status();

    const depois = aplicarAlternancia(antes, "modoPrivacidade", true);

    expect(depois.modoPrivacidade.ativo).toBe(true);
    expect(depois.camadasLigadas).toBe(antes.camadasLigadas + 1);
    expect(depois.discoProtegido).toEqual(antes.discoProtegido);
    expect(antes.modoPrivacidade.ativo).toBe(false);
  });

  it("repetir o mesmo valor não mexe no placar", () => {
    const antes = status();

    expect(aplicarAlternancia(antes, "discoProtegido", true)).toBe(antes);
  });

  it("camada sem comando próprio fica como está", () => {
    const antes = status();

    expect(aplicarAlternancia(antes, "bancoCifrado", true)).toBe(antes);
  });
});

describe("aplicarInatividade", () => {
  it("troca minutos e bandeja sem mexer no placar", () => {
    const depois = aplicarInatividade(status(), { minutos: 1, travarNaBandeja: true });

    expect(depois.bloqueioInatividade).toEqual({ ativo: true, minutos: 1, travarNaBandeja: true });
    expect(depois.camadasLigadas).toBe(3);
  });
});

describe("validadeDoTeste", () => {
  it("nunca testado devolve null", () => {
    expect(validadeDoTeste(null, AGORA)).toBeNull();
  });

  it("dentro dos 7 dias conta os dias que faltam", () => {
    expect(validadeDoTeste("2026-01-12T10:00:00.000Z", AGORA)).toEqual({ vencido: false, texto: "vale 4 d" });
  });

  it("no instante do 7º dia ainda vale; um segundo depois venceu", () => {
    expect(validadeDoTeste("2026-01-08T12:00:00.000Z", AGORA)?.vencido).toBe(false);
    expect(validadeDoTeste("2026-01-08T11:59:59.000Z", AGORA)?.vencido).toBe(true);
  });
});

describe("nomeDaNuvem", () => {
  it.each([
    ["pasta_sincronizada_onedrive", "OneDrive"],
    ["pasta_sincronizada_gdrive", "Google Drive"],
    ["pasta_sincronizada_dropbox", "Dropbox"],
    ["pasta_sincronizada_syncthing", "Syncthing"],
    ["pasta_sincronizada_nova", "uma pasta sincronizada"],
  ])("%s → %s", (codigo, nome) => {
    expect(nomeDaNuvem(codigo)).toBe(nome);
  });
});
