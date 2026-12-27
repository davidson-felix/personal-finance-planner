// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
}));

import { copiarSegredo } from "./areaDeTransferencia";

describe("areaDeTransferencia", () => {
  let writeTextMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    invokeMock.mockReset();
    writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, {
      clipboard: {
        writeText: writeTextMock,
      },
    });
  });

  it("copiar_chama_o_comando_do_rust_com_o_texto", async () => {
    invokeMock.mockResolvedValueOnce(undefined);
    const sucesso = await copiarSegredo("minha-frase-secreta");
    expect(sucesso).toBe(true);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("area_transferencia_copiar_segredo", {
      texto: "minha-frase-secreta",
    });
  });

  it("copiar_devolve_false_quando_o_rust_recusa_e_nao_lanca", async () => {
    invokeMock.mockRejectedValueOnce(new Error("Rust falhou"));
    const sucesso = await copiarSegredo("minha-frase-secreta");
    expect(sucesso).toBe(false);
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it("copiar_nao_toca_em_navigator_clipboard", async () => {
    invokeMock.mockResolvedValueOnce(undefined);
    await copiarSegredo("segredo");
    expect(writeTextMock).not.toHaveBeenCalled();
  });
});
