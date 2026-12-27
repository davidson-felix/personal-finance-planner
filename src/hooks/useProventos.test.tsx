import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { criarQueryClient } from "@/lib/queryClient";

const invokeCommandMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

import {
  useGuardarHoleritesEmLote,
  useDesfazerProventosEmLote,
} from "./useProventos";

function criarWrapper() {
  const queryClient = criarQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

describe("useProventos", () => {
  it("useGuardarHoleritesEmLote chama proventos_historico_confirmar_lote com itens e invalida caixa, proventos e renda", async () => {
    const resultadoMock = {
      guardados: [
        {
          id: 11,
          ano: "2026",
          mes: "01",
          valorLiquidoCentavos: 500000,
          origem: "holerite" as const,
          caminhoDocumento: "C:/Docs/Holerite_2026_01.pdf",
          hashSha256: null,
          confirmadoEm: "2026-10-23T10:00:00Z",
          desfeitoEm: null,
        },
      ],
      recusados: [],
    };
    invokeCommandMock.mockResolvedValueOnce(resultadoMock);
    const { queryClient, wrapper } = criarWrapper();
    const invalidar = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useGuardarHoleritesEmLote(), { wrapper });

    const itens = [
      {
        ano: "2026",
        mes: "01",
        valorCentavos: 500000,
        caminho: "C:/Docs/Holerite_2026_01.pdf",
      },
    ];

    const retorno = await result.current.mutateAsync(itens);
    expect(retorno).toEqual(resultadoMock);
    expect(invokeCommandMock).toHaveBeenCalledWith("proventos_historico_confirmar_lote", { itens });
    await waitFor(() => {
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["caixa"] });
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["proventos"] });
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["renda"] });
    });
  });

  it("useDesfazerProventosEmLote chama proventos_historico_desfazer_lote com ids e invalida caixa, proventos e renda", async () => {
    invokeCommandMock.mockResolvedValueOnce(undefined);
    const { queryClient, wrapper } = criarWrapper();
    const invalidar = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useDesfazerProventosEmLote(), { wrapper });

    await result.current.mutateAsync([11, 12]);
    expect(invokeCommandMock).toHaveBeenCalledWith("proventos_historico_desfazer_lote", { ids: [11, 12] });
    await waitFor(() => {
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["caixa"] });
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["proventos"] });
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["renda"] });
    });
  });
});
