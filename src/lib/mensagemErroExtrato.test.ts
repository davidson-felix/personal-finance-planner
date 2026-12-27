import { describe, expect, it } from "vitest";
import { mensagemErroExtrato } from "./mensagemErroExtrato";

describe("mensagemErroExtrato", () => {
  it("traduz erro de banco travado ou ocupado", () => {
    expect(mensagemErroExtrato(new Error("error returned from database: (code: 5) database is locked"))).toBe(
      "O banco está ocupado. Tente de novo em alguns segundos.",
    );
    expect(mensagemErroExtrato("database busy")).toBe(
      "O banco está ocupado. Tente de novo em alguns segundos.",
    );
  });

  it("traduz valor fora dos limites", () => {
    expect(mensagemErroExtrato(new Error("valor_centavos fora dos limites permitidos"))).toBe(
      "Valor fora do limite aceito.",
    );
  });

  it("traduz falha na descoberta de pastas", () => {
    expect(mensagemErroExtrato(new Error("descoberta de pastas falhou na thread de I/O"))).toBe(
      "Não foi possível ler as pastas de contas.",
    );
  });

  it("qualquer outro erro vira mensagem genérica amigável", () => {
    expect(mensagemErroExtrato(new Error("erro desconhecido"))).toBe("Algo deu errado. Tente de novo.");
    expect(mensagemErroExtrato(null)).toBe("Algo deu errado. Tente de novo.");
    expect(mensagemErroExtrato(undefined)).toBe("Algo deu errado. Tente de novo.");
  });
});
