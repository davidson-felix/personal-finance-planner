import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CascaCalculadora } from "./LayoutCalculadora";
import { EstadoCalculo, LadoComparacao, SeloResposta } from "./Resultado";
import type { TomSelo } from "./selo";

function montar() {
  return render(
    <CascaCalculadora
      recentes={<button type="button">Recentes</button>}
      resposta={<p>Resposta</p>}
      cenarios={<p>Cenários</p>}
      numeros={<p>Seus números</p>}
    >
      <p>Gráfico</p>
    </CascaCalculadora>,
  );
}

describe("CascaCalculadora (Opção 3)", () => {
  it("em tela larga os números ficam à esquerda e a resposta com ações e gráfico à direita", () => {
    const { container } = montar();
    const raiz = container.firstElementChild as HTMLElement;

    expect(raiz.className).toContain("min-[1000px]:grid-cols-[");
    expect(screen.getByText("Seus números").parentElement?.className).toContain("min-[1000px]:col-start-1");
    expect(screen.getByText("Resposta").closest("[data-resposta]")?.className).toContain("min-[1000px]:col-start-2");
    expect(screen.getByText("Cenários").closest("[data-resposta]")).not.toBeNull();
    expect(screen.getByText("Recentes").closest("[data-resposta]")).not.toBeNull();
    expect(screen.getByText("Gráfico").parentElement?.className).toContain("min-[1000px]:col-start-2");
  });

  it("a ordem no DOM não muda: resposta, cenários, recentes, números, detalhe (Tab e leitor de tela)", () => {
    montar();
    const ordem = ["Resposta", "Cenários", "Recentes", "Seus números", "Gráfico"].map((t) => screen.getByText(t));
    for (let i = 1; i < ordem.length; i++) {
      expect(ordem[i - 1].compareDocumentPosition(ordem[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it("INT-CALC-C5: 'Ir ao campo' no fallback de entradaInvalida expande 'Mais premissas' recolhida quando só há campo vazio/inválido interno", async () => {
    function FixturePremissaVazia() {
      const [aberta, setAberta] = useState(false);
      return (
        <CascaCalculadora
          resposta={
            <EstadoCalculo temResultado={false} erro={null} entradaInvalida atualizando={false}>
              <p>resultado</p>
            </EstadoCalculo>
          }
          numeros={
            <div>
              <label htmlFor="principal-ok">Valor principal</label>
              <input id="principal-ok" defaultValue="1000" />
              <button
                type="button"
                aria-expanded={aberta}
                data-premissas="ir sobre o rendimento"
                onClick={() => setAberta((v) => !v)}
              >
                Mais premissas
              </button>
              {aberta && (
                <div>
                  <label htmlFor="premissa-vazia">IR sobre o rendimento</label>
                  <input id="premissa-vazia" defaultValue="" />
                </div>
              )}
            </div>
          }
        />
      );
    }

    render(<FixturePremissaVazia />);
    fireEvent.click(screen.getByRole("button", { name: "Ir ao campo" }));
    expect(screen.getByRole("button", { name: "Mais premissas" })).toHaveAttribute("aria-expanded", "true");
    await waitFor(() => expect(screen.getByLabelText("IR sobre o rendimento")).toHaveFocus());
  });

  it("eleva o bloco [data-resposta] em cartão OLED com superfície elevada, borda e cantos arredondados", () => {
    const { container } = montar();
    const raiz = container.firstElementChild as HTMLElement;
    const resposta = screen.getByText("Resposta").closest("[data-resposta]") as HTMLElement;

    expect(raiz.className).toContain("max-w-none");
    expect(raiz.className).toContain("min-[1000px]:grid-cols-[17.5rem_minmax(0,1fr)]");
    expect(resposta.className).toContain("bg-bg-elevated");
    expect(resposta.className).toContain("rounded-xl");
    expect(resposta.className).toContain("border");
  });

  it.each<[TomSelo, string]>([
    ["bom", "border-positive/30 bg-positive/10 text-positive"],
    ["atencao", "border-warning/30 bg-warning/10 text-warning"],
    ["ruim", "border-negative/30 bg-negative/10 text-negative"],
    ["neutro", "border-border-hover/60 bg-surface text-fg-muted"],
  ])("SeloResposta renderiza pílula para tom %s com ícone svg e classes semânticas", (tom, classesEsperadas) => {
    render(<SeloResposta selo={{ tom, texto: `Selo ${tom}` }} />);
    const selo = screen.getByText(`Selo ${tom}`);

    expect(selo.tagName).toBe("SPAN");
    expect(selo.querySelector("svg")).not.toBeNull();
    expect(selo.className).toContain("rounded-full");
    for (const classe of classesEsperadas.split(" ")) {
      expect(selo.className).toContain(classe);
    }
  });

  it("LadoComparacao destaca o vencedor em bg-surface com pílula 'Mais vantajoso' distinto do perdedor em bg-bg-elevated", () => {
    render(
      <div>
        <LadoComparacao titulo="SAC" valor="R$ 100.000,00" legenda="parcela cai" vencedor />
        <LadoComparacao titulo="Price" valor="R$ 120.000,00" legenda="parcela fixa" vencedor={false} />
      </div>,
    );

    const cardVencedor = screen.getByRole("region", { name: "SAC — mais vantajoso" });
    const cardPerdedor = screen.getByRole("region", { name: "Price" });
    const seloVencedor = screen.getByText("Mais vantajoso");

    expect(cardVencedor.className).toContain("bg-surface");
    expect(cardVencedor.className).toContain("border-positive/45");
    expect(seloVencedor.className).toContain("rounded-full");
    expect(seloVencedor.className).toContain("bg-positive/10");
    expect(cardPerdedor.className).toContain("bg-bg-elevated");
    expect(cardPerdedor.className).toContain("border-border-hover/60");
  });
});
