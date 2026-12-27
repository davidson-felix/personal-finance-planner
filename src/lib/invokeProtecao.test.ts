import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import { comoErroDeProtecao, invokeProtecao } from "./tauri";

beforeEach(() => {
  invokeMock.mockReset();
});

describe("invokeProtecao", () => {
  it("devolve o que o comando devolveu", async () => {
    invokeMock.mockResolvedValue({ totalCamadas: 8 });

    await expect(invokeProtecao("protecao_status")).resolves.toEqual({ totalCamadas: 8 });
    expect(invokeMock).toHaveBeenCalledWith("protecao_status", undefined);
  });

  it("T-UX27: texto puro do Tauri vira ARGUMENTO_INVALIDO, sem o texto técnico", async () => {
    invokeMock.mockRejectedValue("unknown variant `camadaInventada`, expected one of `discoProtegido`");

    const erro = await invokeProtecao("protecao_camada_alternar", { requisicao: {} }).catch((e: unknown) => e);

    expect(erro).toEqual({
      codigo: "ARGUMENTO_INVALIDO",
      mensagem: "Esse valor não é aceito. Revise o campo e tente de novo.",
    });
    expect(JSON.stringify(erro)).not.toContain("camadaInventada");
  });

  it("repassa { codigo, mensagem } do Rust sem mexer", async () => {
    invokeMock.mockRejectedValue({ codigo: "PIN_INCORRETO", mensagem: "PIN incorreto. Digite de novo." });

    await expect(invokeProtecao("protecao_camada_alternar")).rejects.toEqual({
      codigo: "PIN_INCORRETO",
      mensagem: "PIN incorreto. Digite de novo.",
    });
  });

  it.each([
    ["código fora da lista", { codigo: "OUTRO", mensagem: "x" }],
    ["sem mensagem", { codigo: "PIN_INCORRETO" }],
    ["Error do JS", new Error("falha")],
    ["null", null],
  ])("%s vira ARGUMENTO_INVALIDO", (_nome, recebido) => {
    expect(comoErroDeProtecao(recebido).codigo).toBe("ARGUMENTO_INVALIDO");
  });
});
