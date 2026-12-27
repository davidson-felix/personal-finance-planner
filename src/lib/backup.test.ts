import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackupStatus } from "@/types/configuracoes";
import { backupDesatualizado } from "./backup";

const hoje = new Date("2026-09-20T12:00:00Z");

function status(overrides: Partial<BackupStatus> = {}): BackupStatus {
  return { configurado: true, destino: "D:/backups", ultimoBackup: hoje.toISOString(), ...overrides };
}

describe("backupDesatualizado", () => {
  it("sem backup nenhum e sem cópia extra é desatualizado", () => {
    expect(backupDesatualizado(status({ configurado: false, ultimoBackup: null }), hoje)).toBe(true);
  });

  it("configurado mas nunca rodou é desatualizado", () => {
    expect(backupDesatualizado(status({ ultimoBackup: null }), hoje)).toBe(true);
  });

  it("backup feito agora não é desatualizado", () => {
    expect(backupDesatualizado(status({ ultimoBackup: hoje.toISOString() }), hoje)).toBe(false);
  });

  it("backup de 7 dias atrás ainda não é desatualizado", () => {
    const seteDiasAtras = new Date(hoje.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
    expect(backupDesatualizado(status({ ultimoBackup: seteDiasAtras }), hoje)).toBe(false);
  });

  it("backup de mais de 7 dias atrás é desatualizado", () => {
    const oitoDiasAtras = new Date(hoje.getTime() - 8 * 24 * 60 * 60 * 1000).toISOString();
    expect(backupDesatualizado(status({ ultimoBackup: oitoDiasAtras }), hoje)).toBe(true);
  });
});

describe("backupDesatualizado nos limites do prazo", () => {
  const DIA_MS = 24 * 60 * 60 * 1000;
  const agora = new Date("2026-10-10T09:30:00Z");

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(agora);
  });
  afterEach(() => vi.useRealTimers());

  function desatualizadoCom(ultimoBackup: string | null, configurado = true): boolean {
    return backupDesatualizado(status({ configurado, ultimoBackup }), new Date());
  }

  it("7 dias exatos ainda vale", () => {
    expect(desatualizadoCom(new Date(agora.getTime() - 7 * DIA_MS).toISOString())).toBe(false);
  });

  it("7 dias e 1 ms já é desatualizado", () => {
    expect(desatualizadoCom(new Date(agora.getTime() - 7 * DIA_MS - 1).toISOString())).toBe(true);
  });

  it("último backup no futuro (relógio adiantado) não é desatualizado", () => {
    expect(desatualizadoCom(new Date(agora.getTime() + DIA_MS).toISOString())).toBe(false);
  });

  it("sem último backup é desatualizado", () => {
    expect(desatualizadoCom(null)).toBe(true);
  });

  it("backup diário de ontem sem cópia extra não é desatualizado", () => {
    expect(desatualizadoCom(new Date(agora.getTime() - DIA_MS).toISOString(), false)).toBe(false);
  });
});
