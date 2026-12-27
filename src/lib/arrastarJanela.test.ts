// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { ehAlvoInterativo, iniciarArrasteSeLivre } from "./arrastarJanela";

function criarEvento(parcial: Partial<{ button: number; detail: number; defaultPrevented: boolean; target: EventTarget | null }>) {
  return {
    button: 0,
    detail: 1,
    defaultPrevented: false,
    target: document.createElement("div"),
    ...parcial,
  };
}

describe("arrastarJanela", () => {
  it("inicia startDragging no clique esquerdo em área livre", () => {
    const startDragging = vi.fn(async () => {});
    const toggleMaximize = vi.fn(async () => {});

    const acao = iniciarArrasteSeLivre(criarEvento({}), { startDragging, toggleMaximize });

    expect(acao).toBe("arrastar");
    expect(startDragging).toHaveBeenCalledTimes(1);
    expect(toggleMaximize).not.toHaveBeenCalled();
  });

  it("ignora botão direito, evento cancelado e alvos interativos", () => {
    const startDragging = vi.fn(async () => {});
    const botao = document.createElement("button");
    const spanDentro = document.createElement("span");
    botao.appendChild(spanDentro);
    const link = document.createElement("a");
    const campo = document.createElement("input");
    const marcado = document.createElement("div");
    marcado.setAttribute("data-sem-arrastar", "");

    expect(ehAlvoInterativo(spanDentro)).toBe(true);
    expect(ehAlvoInterativo(link)).toBe(true);
    expect(ehAlvoInterativo(campo)).toBe(true);
    expect(ehAlvoInterativo(marcado)).toBe(true);

    expect(iniciarArrasteSeLivre(criarEvento({ button: 2 }), { startDragging })).toBeNull();
    expect(iniciarArrasteSeLivre(criarEvento({ defaultPrevented: true }), { startDragging })).toBeNull();
    expect(iniciarArrasteSeLivre(criarEvento({ target: spanDentro }), { startDragging })).toBeNull();
    expect(iniciarArrasteSeLivre(criarEvento({ target: link }), { startDragging })).toBeNull();
    expect(iniciarArrasteSeLivre(criarEvento({ target: campo }), { startDragging })).toBeNull();
    expect(startDragging).not.toHaveBeenCalled();
  });

  it("maximiza no duplo clique quando permitido e não gera unhandledRejection", async () => {
    const nodeProcess = (
      globalThis as unknown as {
        process?: {
          on(e: "unhandledRejection", fn: (r: unknown) => void): void;
          off(e: "unhandledRejection", fn: (r: unknown) => void): void;
        };
      }
    ).process;
    expect(nodeProcess).toBeDefined();
    const rejeicoes: unknown[] = [];
    const aoRejeitar = (motivo: unknown) => rejeicoes.push(motivo);
    nodeProcess?.on("unhandledRejection", aoRejeitar);

    try {
      const startDragging = vi.fn(async () => {
        throw new Error("falha arrastar");
      });
      const toggleMaximize = vi.fn(async () => {
        throw new Error("falha maximizar");
      });

      expect(iniciarArrasteSeLivre(criarEvento({ detail: 2 }), { startDragging, toggleMaximize }, { permitirDuploClique: true })).toBe("maximizar");
      expect(iniciarArrasteSeLivre(criarEvento({ detail: 1 }), { startDragging, toggleMaximize })).toBe("arrastar");
      expect(iniciarArrasteSeLivre(criarEvento({ detail: 2 }), { startDragging, toggleMaximize })).toBeNull();

      const regiaoNativa = document.createElement("div");
      regiaoNativa.setAttribute("data-tauri-drag-region", "");
      expect(
        iniciarArrasteSeLivre(
          criarEvento({ target: regiaoNativa, detail: 1 }),
          { startDragging, toggleMaximize },
          { respeitarDragRegionNativo: true },
        ),
      ).toBeNull();

      await new Promise((r) => setTimeout(r, 0));
      expect(rejeicoes).toEqual([]);
    } finally {
      nodeProcess?.off("unhandledRejection", aoRejeitar);
    }
  });
});
