import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";

const { setZoomMock } = vi.hoisted(() => ({ setZoomMock: vi.fn() }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setZoom: setZoomMock }) }));
vi.mock("sonner", () => ({ toast: vi.fn() }));

import { aumentarZoom, definirZoom, diminuirZoom } from "@/hooks/useZoom";
import { VisorZoom } from "./VisorZoom";

const visor = () => screen.getByRole("group", { name: "Zoom da interface" });
const porcentagem = () => screen.getByRole("status");

describe("VisorZoom", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setZoomMock.mockReset();
    setZoomMock.mockResolvedValue(undefined);
    act(() => definirZoom(1));
    vi.mocked(toast).mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("começa escondido e não anuncia nada no carregamento", () => {
    render(<VisorZoom />);
    expect(visor()).toHaveAttribute("data-visivel", "false");
    expect(visor()).toHaveAttribute("inert");
  });

  it("aparece com o percentual novo quando o zoom muda", () => {
    render(<VisorZoom />);
    act(() => aumentarZoom());
    expect(visor()).toHaveAttribute("data-visivel", "true");
    expect(visor()).not.toHaveAttribute("inert");
    expect(porcentagem()).toHaveTextContent("110%");
  });

  it("some sozinho depois de 2,5 s", () => {
    render(<VisorZoom />);
    act(() => aumentarZoom());
    act(() => vi.advanceTimersByTime(2400));
    expect(visor()).toHaveAttribute("data-visivel", "true");
    act(() => vi.advanceTimersByTime(200));
    expect(visor()).toHaveAttribute("data-visivel", "false");
  });

  it("com o ponteiro em cima não some, e some depois que ele sai", () => {
    render(<VisorZoom />);
    act(() => aumentarZoom());
    fireEvent.mouseEnter(visor());
    act(() => vi.advanceTimersByTime(10_000));
    expect(visor()).toHaveAttribute("data-visivel", "true");
    fireEvent.mouseLeave(visor());
    act(() => vi.advanceTimersByTime(2600));
    expect(visor()).toHaveAttribute("data-visivel", "false");
  });

  it("cada novo degrau reinicia a contagem", () => {
    render(<VisorZoom />);
    act(() => aumentarZoom());
    act(() => vi.advanceTimersByTime(2000));
    act(() => aumentarZoom());
    act(() => vi.advanceTimersByTime(2000));
    expect(visor()).toHaveAttribute("data-visivel", "true");
    expect(porcentagem()).toHaveTextContent("125%");
  });

  it("os botões − e + andam um degrau e o 100% redefine", () => {
    render(<VisorZoom />);
    act(() => aumentarZoom());
    fireEvent.click(screen.getByRole("button", { name: "Aumentar zoom" }));
    expect(porcentagem()).toHaveTextContent("125%");
    fireEvent.click(screen.getByRole("button", { name: "Diminuir zoom" }));
    expect(porcentagem()).toHaveTextContent("110%");
    fireEvent.click(screen.getByRole("button", { name: "Redefinir zoom para 100%" }));
    expect(porcentagem()).toHaveTextContent("100%");
    expect(screen.getByRole("button", { name: "Redefinir zoom para 100%" })).toBeDisabled();
  });

  it("no limite o visor continua aparecendo e o botão do limite fica desabilitado", () => {
    act(() => definirZoom(2));
    render(<VisorZoom />);
    expect(screen.getByRole("button", { name: "Aumentar zoom" })).toBeDisabled();
    act(() => vi.advanceTimersByTime(3000));
    act(() => aumentarZoom());
    expect(visor()).toHaveAttribute("data-visivel", "true");
    expect(porcentagem()).toHaveTextContent("200%");

    act(() => definirZoom(0.5));
    act(() => vi.advanceTimersByTime(3000));
    act(() => diminuirZoom());
    expect(visor()).toHaveAttribute("data-visivel", "true");
    expect(screen.getByRole("button", { name: "Diminuir zoom" })).toBeDisabled();
  });

  it("não usa mais o toast para avisar o zoom", () => {
    render(<VisorZoom />);
    act(() => aumentarZoom());
    expect(toast).not.toHaveBeenCalled();
  });

  it("(B-CASCA-6) em 50% compensa escala com transform origin-top sem usar CSS zoom nem invadir Titlebar", () => {
    act(() => definirZoom(0.5));
    render(<VisorZoom />);
    const pill = visor();
    expect(pill.style.zoom).toBe("");
    expect(pill.style.transform).toBe("scale(2)");
    expect(pill.className).toContain("origin-top");
  });

  it("(B2-CASCA-6) foco de teclado mantém o visor aberto e só fecha após blur para fora do grupo", () => {
    render(<VisorZoom />);
    act(() => aumentarZoom());

    const btnAumentar = screen.getByRole("button", { name: "Aumentar zoom" });
    const btnDiminuir = screen.getByRole("button", { name: "Diminuir zoom" });
    fireEvent.focus(btnAumentar);
    act(() => vi.advanceTimersByTime(10_000));
    expect(visor()).toHaveAttribute("data-visivel", "true");

    fireEvent.blur(btnAumentar, { relatedTarget: btnDiminuir });
    fireEvent.focus(btnDiminuir);
    act(() => vi.advanceTimersByTime(10_000));
    expect(visor()).toHaveAttribute("data-visivel", "true");

    fireEvent.blur(btnDiminuir, { relatedTarget: null });
    act(() => vi.advanceTimersByTime(2600));
    expect(visor()).toHaveAttribute("data-visivel", "false");
  });

  it("(INT-CSC-L4) ativar botão que fica desabilitado transfere foco para botão habilitado do grupo e permite fechar após blur", () => {
    render(<VisorZoom />);
    act(() => aumentarZoom()); // 110%

    const btnRedefinir = screen.getByRole("button", { name: "Redefinir zoom para 100%" });
    const btnAumentar = screen.getByRole("button", { name: "Aumentar zoom" });
    act(() => btnRedefinir.focus());
    expect(document.activeElement).toBe(btnRedefinir);

    fireEvent.click(btnRedefinir);
    expect(btnRedefinir).toBeDisabled();
    expect(document.activeElement).toBe(btnAumentar);
    expect(visor().contains(document.activeElement)).toBe(true);

    // Após sair o foco do grupo, o visor fecha normalmente em 2,5 s
    act(() => btnAumentar.blur());
    act(() => vi.advanceTimersByTime(2600));
    expect(visor()).toHaveAttribute("data-visivel", "false");

    // Chegar ao máximo (200%) via botão "+" transfere foco para "Diminuir zoom"
    act(() => definirZoom(1.75));
    const btnDiminuir = screen.getByRole("button", { name: "Diminuir zoom" });
    act(() => btnAumentar.focus());
    fireEvent.click(btnAumentar);
    expect(btnAumentar).toBeDisabled();
    expect(document.activeElement).toBe(btnDiminuir);

    // Chegar ao mínimo (50%) via botão "-" transfere foco para "Aumentar zoom"
    act(() => definirZoom(0.67));
    act(() => btnDiminuir.focus());
    fireEvent.click(btnDiminuir);
    expect(btnDiminuir).toBeDisabled();
    expect(document.activeElement).toBe(btnAumentar);
  });

  it("REV-REACT-2: redefinir zoom estando em 200% transfere foco para Diminuir zoom em vez de perder para body", () => {
    render(<VisorZoom />);
    act(() => definirZoom(2));

    const btnRedefinir = screen.getByRole("button", { name: "Redefinir zoom para 100%" });
    const btnDiminuir = screen.getByRole("button", { name: "Diminuir zoom" });
    act(() => btnRedefinir.focus());
    expect(document.activeElement).toBe(btnRedefinir);

    fireEvent.click(btnRedefinir);
    expect(document.activeElement).toBe(btnDiminuir);
    expect(visor().contains(document.activeElement)).toBe(true);
  });

  it("(INT-CSC-L5) região aria-live polite fica fora de [inert], vazia no mount e anuncia após ajuste preservando role=status único", () => {
    const { container } = render(<VisorZoom />);
    const live = container.querySelector('[aria-live="polite"][aria-atomic="true"]');
    expect(live).not.toBeNull();
    expect(live?.closest("[inert]")).toBeNull();
    expect(live).toHaveTextContent("");
    expect(screen.getAllByRole("status")).toHaveLength(1);

    act(() => aumentarZoom());
    expect(live?.closest("[inert]")).toBeNull();
    expect(live).toHaveTextContent("110%");
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(visor()).not.toHaveAttribute("inert");
  });

  it("(INT-CSC-L7) Escape dispensa o visor visível e restaura o foco prévio para fora do grupo", () => {
    render(
      <>
        <button type="button">Ação externa</button>
        <VisorZoom />
      </>,
    );
    const externo = screen.getByRole("button", { name: "Ação externa" });
    act(() => externo.focus());
    expect(document.activeElement).toBe(externo);

    act(() => aumentarZoom());
    expect(visor()).toHaveAttribute("data-visivel", "true");

    const btnAumentar = screen.getByRole("button", { name: "Aumentar zoom" });
    act(() => btnAumentar.focus());
    expect(document.activeElement).toBe(btnAumentar);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(visor()).toHaveAttribute("data-visivel", "false");
    expect(document.activeElement).toBe(externo);
  });

  it("(Proposta B) pílula usa border-border-hover + ring-1 ring-border-hover e botões usam hover:bg-surface-hover", () => {
    render(<VisorZoom />);
    act(() => aumentarZoom());
    const pill = visor();
    expect(pill).toHaveClass("border-border-hover", "ring-1", "ring-border-hover");

    const btnAumentar = screen.getByRole("button", { name: "Aumentar zoom" });
    expect(btnAumentar.className).toContain("hover:bg-surface-hover");
    expect(btnAumentar.className).not.toContain("hover:bg-white/[0.08]");
  });
});
