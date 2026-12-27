import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { useEntradaAmortizar, useEntradaJuros } from "./entradas";
import { SimulacoesProvider } from "./SimulacoesContext";

vi.mock("@/lib/tauri", () => ({ invokeCommand: vi.fn(() => new Promise(() => {})) }));

function Envoltorio({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <SimulacoesProvider>{children}</SimulacoesProvider>
    </QueryClientProvider>
  );
}

/** Dois leitores do mesmo gancho sob um provedor: a calculadora aberta e o cartão da Mesa. */
function doisLeitores<T>(gancho: () => T) {
  return renderHook(() => ({ calculadora: gancho(), mesa: gancho() }), { wrapper: Envoltorio });
}

describe("entradas compartilhadas pela loja", () => {
  it("o que se digita na calculadora chega à entrada da Mesa", () => {
    const { result } = doisLeitores(useEntradaJuros);
    expect(result.current.mesa.entrada?.aporteCentavos).toBe(50_000);
    act(() => result.current.calculadora.campos.aporte.definir("900"));
    expect(result.current.mesa.entrada?.aporteCentavos).toBe(90_000);
  });

  it("o modo do Amortizar escolhido na calculadora vale na Mesa; o padrão não conta como mexer", () => {
    const { result } = doisLeitores(useEntradaAmortizar);
    expect(result.current.mesa.entrada?.modo).toBe("prazo");
    expect(result.current.mesa.modo.escolhido).toBeNull();
    act(() => result.current.calculadora.modo.definir("parcela"));
    expect(result.current.mesa.entrada?.modo).toBe("parcela");
    expect(result.current.mesa.modo.escolhido).toBe("parcela");
  });
});
