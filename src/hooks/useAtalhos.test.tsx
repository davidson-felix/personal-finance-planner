import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { definirOculto, estaOculto } from "@/lib/privacidade";
import { marcarDesbloqueado } from "@/lib/trava";
import { ipc, reiniciarIpc, responder } from "@/test/protecaoIpc";

vi.mock("@/lib/tauri", () => ({
  invokeCommand: vi.fn((cmd: string, args?: Record<string, unknown>) => responder(cmd, args)),
  invokeProtecao: vi.fn((cmd: string, args?: Record<string, unknown>) => responder(cmd, args)),
}));
const navegar = vi.hoisted(() => vi.fn());
vi.mock("react-router-dom", async (importar) => ({
  ...(await importar<typeof import("react-router-dom")>()),
  useNavigate: () => navegar,
}));

import { AtalhosGlobais } from "@/components/layout/AtalhosGlobais";

function montar(extra?: React.ReactNode) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <MemoryRouter>
        <AtalhosGlobais />
        {extra}
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const assentar = () => act(() => new Promise<void>((r) => setTimeout(r, 20)));

beforeEach(() => {
  reiniciarIpc();
  sessionStorage.clear();
  navegar.mockReset();
});
afterEach(() => act(() => definirOculto(false)));

describe("useAtalhos", () => {
  it("interrogacao_abre_a_lista_e_e_ignorada_em_campo_e_com_dialogo_aberto", async () => {
    montar(<input aria-label="busca" />);
    await assentar();

    fireEvent.keyDown(screen.getByLabelText("busca"), { key: "?", shiftKey: true });
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
    const dialogo = await screen.findByRole("dialog");
    expect(dialogo.textContent).toContain("Ctrl+Shift+P");
    expect(dialogo.textContent).toContain("Esconder ou mostrar valores");

    // Com o diálogo aberto, o segundo «?» não empilha outro.
    fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);

    fireEvent.keyDown(document.body, { key: "Escape" });
    await assentar();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("ctrl_shift_p_alterna_a_privacidade_e_o_titlebar_mostra_valores_escondidos", async () => {
    montar();
    await assentar();
    expect(estaOculto()).toBe(false);

    const evento = fireEvent.keyDown(window, { key: "P", ctrlKey: true, shiftKey: true });
    expect(evento).toBe(false); // preventDefault: o navegador não abre outra janela
    expect(estaOculto()).toBe(true);

    fireEvent.keyDown(window, { key: "p", ctrlKey: true, shiftKey: true });
    expect(estaOculto()).toBe(false);
  });

  it("ctrl_shift_p_funciona_com_o_foco_dentro_de_um_campo", async () => {
    montar(<input aria-label="busca" />);
    await assentar();
    fireEvent.keyDown(screen.getByLabelText("busca"), { key: "P", ctrlKey: true, shiftKey: true });
    expect(estaOculto()).toBe(true);
  });

  it("ctrl_shift_l_trava_o_app_so_com_pin_ativo", async () => {
    marcarDesbloqueado();
    montar();
    await assentar();

    fireEvent.keyDown(window, { key: "L", ctrlKey: true, shiftKey: true });
    expect(navegar).toHaveBeenCalledWith("/bloqueio", { replace: true });
    expect(sessionStorage.getItem("trava:desbloqueado")).toBeNull();
  });

  it("ctrl_shift_l_sem_pin_nao_faz_nada", async () => {
    ipc.temPin = false;
    marcarDesbloqueado();
    montar();
    await assentar();

    fireEvent.keyDown(window, { key: "L", ctrlKey: true, shiftKey: true });
    expect(navegar).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("trava:desbloqueado")).toBe("1");
  });

  it("opcao_abrir_sempre_escondido_liga_a_privacidade_na_partida", async () => {
    reiniciarIpc((s) => {
      s.modoPrivacidade = { ativo: true, sempreAbrirOculto: true };
    });
    montar();
    await assentar();
    expect(estaOculto()).toBe(true);
  });

  // decisão I-CAR-4 de 14/11/2026: diálogo «?» mostra o escopo Carteira com Importar da B3 e Buscar ativo
  it("dialogo_de_atalhos_mostra_o_escopo_carteira_com_os_dois_atalhos", async () => {
    montar();
    await assentar();
    fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
    await screen.findByRole("dialog");

    const secaoCarteira = screen.getByRole("region", { name: "Carteira" });
    expect(within(secaoCarteira).getByRole("heading", { name: "Carteira" })).toBeInTheDocument();
    expect(within(secaoCarteira).getByText("Importar da B3")).toBeInTheDocument();
    expect(within(secaoCarteira).getByText("Ctrl+I")).toBeInTheDocument();
    expect(within(secaoCarteira).getByText("Buscar ativo")).toBeInTheDocument();
    expect(within(secaoCarteira).getByText("/")).toBeInTheDocument();
  });

  // decisão I-CAR-10/I-CAR-12 de 14/11/2026: com um div role alertdialog no body a tecla ? não abre a ajuda
  it("interrogacao_e_ignorada_com_alertdialog_aberto", async () => {
    const alertdialog = document.createElement("div");
    alertdialog.setAttribute("role", "alertdialog");
    document.body.appendChild(alertdialog);

    try {
      montar();
      await assentar();

      fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      document.body.removeChild(alertdialog);
    }
  });

  it("B2-CASCA-10: ignora atalhos durante composição IME (isComposing ou keyCode 229)", async () => {
    montar();
    await assentar();

    fireEvent.keyDown(document.body, { key: "?", shiftKey: true, isComposing: true });
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.keyDown(document.body, { key: "?", shiftKey: true, keyCode: 229 });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("B2-CASCA-10: Ctrl+Shift+L sem PIN não chama preventDefault()", async () => {
    ipc.temPin = false;
    marcarDesbloqueado();
    montar();
    await assentar();

    const evento = new KeyboardEvent("keydown", {
      key: "L",
      ctrlKey: true,
      shiftKey: true,
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(evento);
    });

    expect(evento.defaultPrevented).toBe(false);
    expect(navegar).not.toHaveBeenCalled();
  });

  it("(INT-CSC-L3) diálogo «?» rola verticalmente por teclado e evita quebra nas teclas", async () => {
    montar();
    await assentar();

    fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
    const dialogo = await screen.findByRole("dialog");

    expect(dialogo).toHaveClass("max-h-[85vh]", "flex", "flex-col", "overflow-hidden");

    const lista = dialogo.querySelector('[tabindex="0"]');
    expect(lista).not.toBeNull();
    expect(lista).toHaveClass(
      "min-h-0",
      "flex-1",
      "overflow-x-clip",
      "overflow-y-auto",
      "fade-rolagem",
      "pr-1",
      "focus-visible:outline-2",
      "focus-visible:outline-focus",
    );

    const dd = dialogo.querySelector("dd");
    expect(dd).toHaveClass("shrink-0");

    const kbd = dialogo.querySelector("kbd");
    expect(kbd).toHaveClass("whitespace-nowrap");
  });
});
