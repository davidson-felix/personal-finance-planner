import { QueryClientProvider, useMutation } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { criarQueryClient } from "@/lib/queryClient";
import { BarraGravacao } from "./BarraGravacao";

function Gravador({ promessa }: { promessa: Promise<void> }) {
  const mutacao = useMutation({ mutationFn: () => promessa });
  return (
    <button type="button" onClick={() => mutacao.mutate()}>
      gravar
    </button>
  );
}

describe("BarraGravacao", () => {
  it("aparece no clique enquanto a gravação corre e some ao terminar", async () => {
    let concluir!: () => void;
    const promessa = new Promise<void>((resolver) => {
      concluir = resolver;
    });
    render(
      <QueryClientProvider client={criarQueryClient()}>
        <BarraGravacao />
        <Gravador promessa={promessa} />
      </QueryClientProvider>,
    );

    expect(screen.queryByTestId("barra-gravacao")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "gravar" }));
    const barra = await screen.findByTestId("barra-gravacao");
    expect(barra).toHaveAttribute("aria-hidden", "true");
    expect(barra.className).toContain("h-[2px]");

    await act(async () => {
      concluir();
      await promessa;
    });
    await waitFor(() => expect(screen.queryByTestId("barra-gravacao")).toBeNull());
  });
});
