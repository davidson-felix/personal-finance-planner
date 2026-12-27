import { act, render, renderHook, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { SimulacoesProvider, useLojaSimulacoes } from "./SimulacoesContext";
import { type EstadoCampo, restaurarCampos, useCampo } from "./useCampo";

const CHAVE = { calculadora: "idade-do-milhao", chave: "aporte" } as const;

function comProvedor({ children }: { children: ReactNode }) {
  return <SimulacoesProvider>{children}</SimulacoesProvider>;
}

/** Guarda o último estado do campo para o teste ler fora do render. */
function Campo({ padrao, guardar }: { padrao: string; guardar: (c: EstadoCampo) => void }) {
  const campo = useCampo("reais", padrao, CHAVE);
  guardar(campo);
  return <output>{campo.texto}</output>;
}

describe("SimulacoesProvider", () => {
  it("valor digitado sobrevive à calculadora desmontar e montar de novo", () => {
    // Arrange
    let campo: EstadoCampo | undefined;
    const guardar = (c: EstadoCampo) => (campo = c);
    const { rerender } = render(
      <SimulacoesProvider>
        <Campo padrao="1.000" guardar={guardar} />
      </SimulacoesProvider>,
    );
    // Act
    act(() => campo!.definir("2.500"));
    rerender(<SimulacoesProvider>{null}</SimulacoesProvider>);
    rerender(
      <SimulacoesProvider>
        <Campo padrao="1.000" guardar={guardar} />
      </SimulacoesProvider>,
    );
    // Assert
    expect(screen.getByText("2.500")).toBeInTheDocument();
    expect(campo!.tocado).toBe(true);
  });

  it("restaurar do histórico escreve no provedor e quem lê a mesma chave vê", () => {
    // Arrange
    const { result } = renderHook(() => ({ campo: useCampo("reais", "1.000", CHAVE), loja: useLojaSimulacoes() }), {
      wrapper: comProvedor,
    });
    // Act
    act(() => {
      restaurarCampos({ aporte: result.current.campo }, { aporte: "aporteMensalCentavos" }, { aporteMensalCentavos: 75_000 });
    });
    // Assert
    expect(result.current.campo.texto).toBe("750,00");
    expect(result.current.loja?.ler(CHAVE.calculadora, CHAVE.chave)).toBe("750,00");
  });

  it("padrão que chega depois vale até digitar", () => {
    // Arrange
    const { result, rerender } = renderHook(({ padrao }) => useCampo("reais", padrao, CHAVE), {
      wrapper: comProvedor,
      initialProps: { padrao: "0" },
    });
    // Act
    rerender({ padrao: "50.000" });
    // Assert
    expect(result.current.texto).toBe("50.000,00");
    expect(result.current.tocado).toBe(false);
    act(() => result.current.definir("10"));
    rerender({ padrao: "80.000" });
    expect(result.current.texto).toBe("10");
  });

  it("chaves diferentes não se misturam", () => {
    const { result } = renderHook(
      () => ({
        a: useCampo("reais", "1", { calculadora: "idade-do-milhao", chave: "aporte" }),
        b: useCampo("reais", "2", { calculadora: "independencia-financeira", chave: "aporte" }),
      }),
      { wrapper: comProvedor },
    );
    act(() => result.current.a.definir("9"));
    expect(result.current.b.texto).toBe("2,00");
  });

  it("definir mantém a mesma função entre renders (o campo é memo)", () => {
    const { result, rerender } = renderHook(() => useCampo("reais", "1", CHAVE), { wrapper: comProvedor });
    const antes = result.current.definir;
    act(() => result.current.definir("3"));
    rerender();
    expect(result.current.definir).toBe(antes);
  });

  it("sem provedor o campo continua local", () => {
    const { result } = renderHook(() => useCampo("reais", "1.000", CHAVE));
    act(() => result.current.definir("5"));
    expect(result.current.texto).toBe("5");
    expect(result.current.tocado).toBe(true);
  });
});
