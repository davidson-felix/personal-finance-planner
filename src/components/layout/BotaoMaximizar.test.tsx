import { Profiler } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTO_SNAP } from "@/lib/janelaSnap";
import { BotaoMaximizar } from "./BotaoMaximizar";

let ouvinte: ((e: { payload: string }) => void) | undefined;
let maximizada = false;
let aoRedimensionar: (() => void) | undefined;
const chamadas: { cmd: string; args?: Record<string, unknown> }[] = [];

const { isMaximizedMock, onResizedMock } = vi.hoisted(() => ({
  isMaximizedMock: vi.fn(),
  onResizedMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (nome: string, cb: (e: { payload: string }) => void) => {
    if (nome === EVENTO_SNAP) ouvinte = cb;
    return () => {
      ouvinte = undefined;
    };
  }),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: isMaximizedMock,
    onResized: onResizedMock,
  }),
}));
vi.mock("@/lib/tauri", () => ({
  invokeCommand: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    chamadas.push({ cmd, args });
  }),
}));

let caixa = { left: 1100, top: 0, width: 46, height: 36 };
const quadros: FrameRequestCallback[] = [];

beforeEach(() => {
  chamadas.length = 0;
  quadros.length = 0;
  ouvinte = undefined;
  aoRedimensionar = undefined;
  maximizada = false;
  isMaximizedMock.mockReset();
  isMaximizedMock.mockImplementation(async () => maximizada);
  onResizedMock.mockReset();
  onResizedMock.mockImplementation(async (cb: () => void) => {
    aoRedimensionar = cb;
    return () => {};
  });
  caixa = { left: 1100, top: 0, width: 46, height: 36 };
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => quadros.push(cb));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("devicePixelRatio", 1);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  HTMLElement.prototype.getBoundingClientRect = () => ({ ...caixa, right: 0, bottom: 0, x: caixa.left, y: caixa.top, toJSON: () => ({}) });
});

const rodarQuadros = () => act(async () => { quadros.splice(0).forEach((q) => q(0)); await Promise.resolve(); });
const montar = (aoAlternar = vi.fn()) => ({ aoAlternar, ...render(<BotaoMaximizar aoAlternar={aoAlternar} />) });

describe("BotaoMaximizar", () => {
  it("manda o retângulo medido ao Rust uma vez e ignora resize com o mesmo retângulo (Q2)", async () => {
    montar();
    await rodarQuadros();
    expect(chamadas).toEqual([{ cmd: "janela_snap_posicionar", args: { x: 1100, y: 0, largura: 46, altura: 36 } }]);
    for (let i = 0; i < 20; i++) fireEvent(window, new Event("resize"));
    await rodarQuadros();
    expect(chamadas).toHaveLength(1);
  });

  it("retângulo novo → 1 IPC novo (Q3)", async () => {
    montar();
    await rodarQuadros();
    caixa = { ...caixa, left: 900 };
    fireEvent(window, new Event("resize"));
    await rodarQuadros();
    expect(chamadas).toHaveLength(2);
    expect(chamadas[1].args).toMatchObject({ x: 900 });
  });

  it("20 resizes iguais não geram nenhum commit React (Q2)", async () => {
    let commits = 0;
    render(<Profiler id="b" onRender={() => commits++}><BotaoMaximizar aoAlternar={() => {}} /></Profiler>);
    await rodarQuadros();
    const base = commits;
    for (let i = 0; i < 20; i++) fireEvent(window, new Event("resize"));
    await rodarQuadros();
    expect(commits).toBe(base);
  });

  it("enter/down/leave pintam o botão e click alterna a janela (Q4)", async () => {
    const { aoAlternar } = montar();
    await rodarQuadros();
    const botao = screen.getByRole("button", { name: "Maximizar" });
    act(() => ouvinte!({ payload: "enter" }));
    expect(botao).toHaveAttribute("data-sobre", "true");
    act(() => ouvinte!({ payload: "down" }));
    expect(botao).toHaveAttribute("data-pressionado", "true");
    act(() => ouvinte!({ payload: "click" }));
    expect(aoAlternar).toHaveBeenCalledTimes(1);
    expect(botao).not.toHaveAttribute("data-pressionado");
    act(() => ouvinte!({ payload: "leave" }));
    expect(botao).not.toHaveAttribute("data-sobre");
  });

  it("clique HTML comum também alterna (sobreposição ainda não posicionada)", () => {
    const { aoAlternar } = montar();
    fireEvent.click(screen.getByRole("button", { name: "Maximizar" }));
    expect(aoAlternar).toHaveBeenCalledTimes(1);
  });

  it("vira \"Restaurar\" quando a janela está maximizada (Q5)", async () => {
    maximizada = true;
    montar();
    await act(async () => { await Promise.resolve(); });
    expect(await screen.findByRole("button", { name: "Restaurar" })).toBeInTheDocument();
    maximizada = false;
    await act(async () => { aoRedimensionar?.(); await Promise.resolve(); });
    expect(await screen.findByRole("button", { name: "Maximizar" })).toBeInTheDocument();
  });

  it("rejeição de isMaximized e onResized não gera unhandledrejection ao montar nem ao desmontar", async () => {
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
    const aoRejeitar = (motivo: unknown) => {
      rejeicoes.push(motivo);
    };
    nodeProcess?.on("unhandledRejection", aoRejeitar);
    isMaximizedMock.mockRejectedValue(new Error("sem janela"));
    onResizedMock.mockRejectedValue(new Error("sem resize"));
    try {
      const { unmount } = montar();
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
      expect(screen.getByRole("button", { name: "Maximizar" })).toBeInTheDocument();
      unmount();
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
      expect(rejeicoes).toEqual([]);
    } finally {
      nodeProcess?.off("unhandledRejection", aoRejeitar);
    }
  });

  it("(INT-CSC-L13) resposta atrasada de isMaximized não sobrescreve estado mais recente", async () => {
    let resolverPrimeira!: (v: boolean) => void;
    let resolverSegunda!: (v: boolean) => void;
    isMaximizedMock
      .mockImplementationOnce(() => new Promise<boolean>((r) => { resolverPrimeira = r; }))
      .mockImplementationOnce(() => new Promise<boolean>((r) => { resolverSegunda = r; }));

    montar();
    await act(async () => { await Promise.resolve(); });
    expect(aoRedimensionar).toBeDefined();

    // Dispara 2ª leitura via onResized
    act(() => { aoRedimensionar?.(); });

    // 2ª chamada resolve primeiro como true ("Restaurar")
    await act(async () => {
      resolverSegunda(true);
      await Promise.resolve();
    });
    expect(screen.getByRole("button", { name: "Restaurar" })).toBeInTheDocument();

    // 1ª chamada resolve depois como false — deve ser ignorada
    await act(async () => {
      resolverPrimeira(false);
      await Promise.resolve();
    });
    expect(screen.getByRole("button", { name: "Restaurar" })).toBeInTheDocument();
  });
});
