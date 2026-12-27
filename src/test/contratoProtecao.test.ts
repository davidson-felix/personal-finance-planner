import { describe, expect, it } from "vitest";
import copiasClaras from "./fixtures/protecao-copias-claras.json";
import status from "./fixtures/protecao-status.json";
import type { ApagarCopiasClarasResultadoDto, CopiasClarasDto, ProtecaoStatusDto } from "@/types/protecao";

/*
 * T-A13: o JSON de exemplo sai do teste de contrato do Rust (`protecao::tests_contrato`). Aqui ele tem de caber
 * no tipo do front e ter só as chaves do espelho: renomear campo de um lado sem o outro reprova.
 */

const chaves = (objeto: object) => Object.keys(objeto).sort();

describe("contrato da Proteção (Rust → TypeScript)", () => {
  it("o JSON do Rust cabe em ProtecaoStatusDto", () => {
    const tipado: ProtecaoStatusDto = status as ProtecaoStatusDto;

    expect(tipado.totalCamadas).toBe(8);
  });

  it("tem exatamente as chaves do espelho, em todos os níveis", () => {
    expect(chaves(status)).toEqual(
      [
        "backupCifrado",
        "bancoCifrado",
        "bloqueioInatividade",
        "camadasLigadas",
        "capturaBloqueada",
        "discoProtegido",
        "modoPrivacidade",
        "pastasSeguras",
        "resumoIA",
        "totalCamadas",
      ].sort(),
    );
    expect(chaves(status.bancoCifrado)).toEqual(["ativadoEm", "ativo", "backupRecenteDisponivel", "migracaoPendente"]);
    expect(chaves(status.pastasSeguras)).toEqual(["alertaSincronizacao", "ativo", "pastasAfetadas", "ultimaVerificacao"]);
    expect(chaves(status.bloqueioInatividade)).toEqual(["ativo", "minutos", "travarNaBandeja"]);
    expect(chaves(status.modoPrivacidade)).toEqual(["ativo", "sempreAbrirOculto"]);
    expect(chaves(status.backupCifrado)).toEqual(["ultimoTesteEm", "validoParaBancoCifrado"]);
    expect(chaves(status.discoProtegido)).toEqual(["ativo", "declaradoEm"]);
    expect(chaves(status.resumoIA)).toEqual(["ativo", "caminhoArquivo"]);
    expect(chaves(status.capturaBloqueada)).toEqual(["ativo", "naoAplicada"]);
  });

  it("todo número é inteiro e os minutos são 1, 5 ou 15", () => {
    const numeros: number[] = [];
    const varrer = (valor: unknown) => {
      if (typeof valor === "number") numeros.push(valor);
      else if (valor && typeof valor === "object") Object.values(valor).forEach(varrer);
    };
    varrer(status);

    expect(numeros.every(Number.isInteger)).toBe(true);
    expect([1, 5, 15]).toContain(status.bloqueioInatividade.minutos);
  });
});

describe("contrato das cópias em claro (Rust → TypeScript)", () => {
  it("o JSON do Rust cabe em CopiasClarasDto e ApagarCopiasClarasResultadoDto", () => {
    const lista: CopiasClarasDto = copiasClaras.lista;
    const resultado: ApagarCopiasClarasResultadoDto = copiasClaras.resultado;

    expect(lista.totalArquivos).toBe(6);
    expect(resultado.apagados).toBe(5);
  });

  it("tem exatamente as chaves do espelho, só contagens e tamanhos", () => {
    expect(chaves(copiasClaras)).toEqual(["lista", "resultado"]);
    expect(chaves(copiasClaras.lista)).toEqual(["diarios", "preMigracao", "preRestauracao", "totalArquivos", "totalBytes"]);
    expect(chaves(copiasClaras.lista.diarios)).toEqual(["quantidade", "tamanhoBytes"]);
    expect(chaves(copiasClaras.resultado)).toEqual(["apagados", "bytesLiberados", "falhas"]);
  });

  it("nenhum valor é texto: o contrato nunca leva caminho", () => {
    const textos: string[] = [];
    const varrer = (valor: unknown) => {
      if (typeof valor === "string") textos.push(valor);
      else if (valor && typeof valor === "object") Object.values(valor).forEach(varrer);
    };
    varrer(copiasClaras);

    expect(textos).toEqual([]);
  });
});
