// @vitest-environment jsdom
import React from "react";
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { Toaster } from "@/components/ui/sonner";
import {
  DURACAO_TOAST_DESFAZER,
  DURACAO_TOAST_GRAVADO,
  avisarComDesfazer,
  avisarErro,
  avisarGravado,
} from "./feedback";

vi.mock("sonner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("sonner")>();
  return {
    ...actual,
    toast: {
      ...actual.toast,
      success: vi.fn(actual.toast.success),
      error: vi.fn(actual.toast.error),
    },
  };
});

describe("feedback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("avisarGravado chama toast.success com duração 2000", () => {
    avisarGravado("Conta salva.");
    expect(toast.success).toHaveBeenCalledWith("Conta salva.", {
      duration: DURACAO_TOAST_GRAVADO,
    });
    expect(DURACAO_TOAST_GRAVADO).toBe(2000);
  });

  it("avisarComDesfazer chama toast.success com duração 5000, label 'Desfazer' e callback onClick", () => {
    const aoDesfazer = vi.fn();
    avisarComDesfazer("Alvo apagado.", aoDesfazer);
    expect(toast.success).toHaveBeenCalledWith("Alvo apagado.", {
      duration: DURACAO_TOAST_DESFAZER,
      action: {
        label: "Desfazer",
        // A ação vai embrulhada numa guarda contra duplo clique; o efeito é conferido logo abaixo.
        onClick: expect.any(Function),
      },
    });
    expect(DURACAO_TOAST_DESFAZER).toBe(5000);

    const callArgs = vi.mocked(toast.success).mock.calls[0];
    const action = (callArgs[1] as { action: { label: string; onClick: () => void } }).action;
    action.onClick();
    expect(aoDesfazer).toHaveBeenCalledTimes(1);
  });

  it("avisarErro chama toast.error com duration: Infinity, closeButton: true e id igual à mensagem", () => {
    avisarErro("Erro crítico no banco");
    expect(toast.error).toHaveBeenCalledWith("Erro crítico no banco", {
      id: "Erro crítico no banco",
      duration: Number.POSITIVE_INFINITY,
      closeButton: true,
    });
  });

  it("o fechar do erro persistente tem nome em português", async () => {
    const { findByRole } = render(React.createElement(Toaster));
    avisarErro("x");
    const botao = await findByRole("button", { name: "Fechar aviso" });
    expect(botao).toBeInTheDocument();
  });

  // B-CAR-5 (14/11/2026): duplo clique no Desfazer disparava a ação duas vezes.
  it("avisarComDesfazer roda a ação uma vez só, mesmo com dois cliques no Desfazer", () => {
    const aoDesfazer = vi.fn();
    avisarComDesfazer("Feito.", aoDesfazer);
    const chamadas = vi.mocked(toast.success).mock.calls;
    const opcoes = chamadas[chamadas.length - 1][1] as unknown as { action: { onClick: () => unknown } };

    opcoes.action.onClick();
    opcoes.action.onClick();

    expect(aoDesfazer).toHaveBeenCalledTimes(1);
  });
});
