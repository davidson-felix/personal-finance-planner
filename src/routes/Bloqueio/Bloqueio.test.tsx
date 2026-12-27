// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
import { Profiler, StrictMode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { criarQueryClient } from "@/lib/queryClient";

const lerFonte = (relativo: string) =>
  readFileSync(new URL(relativo, import.meta.url), "utf8");

const estado = vi.hoisted(() => ({
  navigate: vi.fn(),
  verificarMutate: vi.fn(),
  segurancaRead: vi.fn(),
}));
vi.mock("react-router-dom", () => ({ useNavigate: () => estado.navigate }));
vi.mock("@/hooks/useSeguranca", () => ({
  useSegurancaRead: () => estado.segurancaRead(),
  useSegurancaVerificar: () => ({ mutate: estado.verificarMutate, isPending: false }),
  useRecuperarPin: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/useIconTheme", () => ({
  useIconThemeRead: () => ({ data: undefined, isPending: false, isError: false }),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    minimize: vi.fn(async () => {}),
    toggleMaximize: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    isMaximized: async () => false,
    onResized: async () => () => {},
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

if (typeof ResizeObserver === "undefined") {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
}

import { Bloqueio } from "./Bloqueio";

type Callbacks = { onSuccess: (correta: boolean) => void; onError: () => void };

function renderBloqueio() {
  return render(
    <QueryClientProvider client={criarQueryClient()}>
      <Bloqueio />
    </QueryClientProvider>
  );
}

function tentar(senha: string): Callbacks {
  fireEvent.change(screen.getByLabelText("Senha"), { target: { value: senha } });
  fireEvent.click(screen.getByRole("button", { name: "Desbloquear" }));
  const [enviada, callbacks] = estado.verificarMutate.mock.lastCall as [string, Callbacks];
  expect(enviada).toBe(senha);
  return callbacks;
}

describe("Bloqueio", () => {
  beforeEach(() => {
    sessionStorage.clear();
    estado.navigate.mockReset();
    estado.verificarMutate.mockReset();
    estado.segurancaRead.mockReset();
    estado.segurancaRead.mockReturnValue({
      data: { ativo: true, minutosAutoTrava: 15 },
      isPending: false,
      refetch: vi.fn(),
    });
  });

  it("manda a senha ao backend e libera o app quando ela confere", () => {
    renderBloqueio();

    const { onSuccess } = tentar("1234");
    act(() => onSuccess(true));

    expect(sessionStorage.getItem("trava:desbloqueado")).toBe("1");
    expect(estado.navigate).toHaveBeenCalledWith("/", { replace: true });
  });

  it("mantém o app travado e avisa quando a senha não confere", () => {
    renderBloqueio();

    const { onSuccess } = tentar("0000");
    act(() => onSuccess(false));

    expect(sessionStorage.getItem("trava:desbloqueado")).toBeNull();
    expect(estado.navigate).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Senha incorreta.");
  });

  it("a 5ª senha errada inicia a contagem do bloqueio e ela anda de segundo em segundo", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-07T12:00:00.000Z"));
    renderBloqueio();

    const { onError } = tentar("0000") as unknown as { onError: (e: unknown) => void };
    act(() => onError("Muitas tentativas. Tente de novo em 30 s."));
    expect(screen.getByRole("alert")).toHaveTextContent("Tente de novo em 30 s");

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Tente de novo em 29 s");
    vi.useRealTimers();
  });

  it("inicia contagem do bloqueio quando o erro vem em minutos (ex: 1 min) (B-BLQ-1)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-07T12:00:00.000Z"));
    renderBloqueio();

    const { onError } = tentar("0000") as unknown as { onError: (e: unknown) => void };
    act(() => onError("Muitas tentativas. Tente de novo em 1 min."));
    expect(screen.getByRole("alert")).toHaveTextContent("Tente de novo em 1 min");
    expect(screen.getByRole("button", { name: "Desbloquear" })).toBeDisabled();

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Tente de novo em 58 s");
    vi.useRealTimers();
  });

  it("redireciona para o app quando o bloqueio está desativado", () => {
    estado.segurancaRead.mockReturnValue({ data: { ativo: false }, isPending: false });
    renderBloqueio();

    expect(estado.navigate).toHaveBeenCalledWith("/", { replace: true });
  });

  it("H5: leitura da segurança que falha não abre o app e oferece «Tentar de novo»", () => {
    const refetch = vi.fn();
    estado.segurancaRead.mockReturnValue({
      data: undefined,
      isPending: false,
      isError: true,
      refetch,
    });
    renderBloqueio();

    expect(estado.navigate).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Não deu para ler a proteção");
    expect(screen.queryByLabelText("Senha")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("H5: releitura que falha em segundo plano, com o dado antigo na mão, não troca a tela", () => {
    estado.segurancaRead.mockReturnValue({
      data: { ativo: true, minutosAutoTrava: 15 },
      isPending: false,
      isError: true,
      refetch: vi.fn(),
    });
    renderBloqueio();

    expect(screen.getByLabelText("Senha")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
  });

  it("limpa o campo de senha e mostra alerta quando a senha está errada", () => {
    renderBloqueio();

    const { onSuccess } = tentar("errada");
    act(() => onSuccess(false));

    expect(screen.getByLabelText("Senha")).toHaveValue("");
    expect(screen.getByRole("alert")).toHaveTextContent("Senha incorreta.");
  });

  it("trata erro na conferência mostrando alerta sem destravar nem navegar", () => {
    renderBloqueio();

    const { onError } = tentar("1234");
    act(() => onError());

    expect(sessionStorage.getItem("trava:desbloqueado")).toBeNull();
    expect(estado.navigate).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Não deu para conferir a senha agora. Tente de novo em alguns segundos."
    );
  });

  it("mantém o botão de desbloquear desabilitado com o campo de senha vazio", () => {
    renderBloqueio();

    expect(screen.getByLabelText("Senha")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Desbloquear" })).toBeDisabled();
  });

  it("a tela de bloqueio tem os botões Minimizar e Fechar da janela", () => {
    renderBloqueio();
    expect(screen.getByRole("button", { name: "Minimizar" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fechar" })).toBeInTheDocument();
  });

  it("avisa Caps Lock ligado e esconde quando desliga", () => {
    renderBloqueio();
    const campo = screen.getByLabelText("Senha");
    fireEvent.keyDown(campo, { key: "A", modifierCapsLock: true });
    const aviso = screen.getByText("Caps Lock ligado.");
    expect(campo.getAttribute("aria-describedby")).toContain(aviso.id);
    fireEvent.keyUp(campo, { key: "a", modifierCapsLock: false });
    expect(screen.queryByText("Caps Lock ligado.")).toBeNull();
  });

  it("esconde o aviso de caps lock ao sair do campo", () => {
    renderBloqueio();
    const campo = screen.getByLabelText("Senha");
    fireEvent.keyDown(campo, { key: "A", modifierCapsLock: true });
    expect(screen.getByText("Caps Lock ligado.")).toBeInTheDocument();
    fireEvent.blur(campo);
    expect(screen.queryByText("Caps Lock ligado.")).toBeNull();
  });

  it("Esc limpa a senha e o erro", () => {
    renderBloqueio();
    const { onSuccess } = tentar("0000");
    act(() => onSuccess(false));
    const campo = screen.getByLabelText("Senha");
    fireEvent.change(campo, { target: { value: "12" } });
    fireEvent.keyDown(campo, { key: "Escape" });
    expect(campo).toHaveValue("");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("o erro de senha tem ícone", () => {
    renderBloqueio();
    const { onSuccess } = tentar("0000");
    act(() => onSuccess(false));
    expect(screen.getByRole("alert").querySelector("svg")).not.toBeNull();
  });

  it("textos dizem o que fazer e o campo tem rótulo visível", () => {
    renderBloqueio();
    expect(screen.getByText("Digite a senha para continuar.")).toBeInTheDocument();
    expect(screen.getByText("Senha", { selector: "label" })).toBeInTheDocument();
    const { onSuccess } = tentar("0000");
    act(() => onSuccess(false));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Senha incorreta. Confira o Caps Lock e digite de novo."
    );
  });

  it("falha da conferência diz para tentar em alguns segundos", () => {
    renderBloqueio();
    const { onError } = tentar("1234");
    act(() => onError());
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Não deu para conferir a senha agora. Tente de novo em alguns segundos."
    );
  });

  it("a rota de bloqueio tem tela de erro", () => {
    expect(lerFonte("../../App.tsx")).toMatch(
      /path: "\/bloqueio", element: <Bloqueio \/>, errorElement: <ErroBloqueio \/>/
    );
  });

  it("foco no campo quando a leitura da seguranca termina", () => {
    estado.segurancaRead.mockReturnValue({ data: undefined, isPending: true });
    const { rerender } = renderBloqueio();
    const campo = screen.getByLabelText("Senha");
    expect(campo).toBeDisabled();

    estado.segurancaRead.mockReturnValue({
      data: { ativo: true, minutosAutoTrava: 15 },
      isPending: false,
    });
    rerender(
      <QueryClientProvider client={criarQueryClient()}>
        <Bloqueio />
      </QueryClientProvider>
    );
    expect(campo).toBeEnabled();
    expect(campo).toHaveFocus();
  });

  it("contagem do bloqueio sincroniza com relogio e visibilitychange ao reabrir", async () => {
    vi.useFakeTimers();
    const dataInicial = new Date("2026-10-21T12:00:00.000Z");
    vi.setSystemTime(dataInicial);

    let dadosSeguranca: { ativo: boolean; minutosAutoTrava: number; bloqueadoSegundos: number | null } = {
      ativo: true,
      minutosAutoTrava: 15,
      bloqueadoSegundos: 900,
    };

    const refetchMock = vi.fn().mockImplementation(() => {
      dadosSeguranca = { ...dadosSeguranca, bloqueadoSegundos: null };
      estado.segurancaRead.mockReturnValue({
        data: dadosSeguranca,
        isPending: false,
        refetch: refetchMock,
      });
      rerender(
        <QueryClientProvider client={criarQueryClient()}>
          <Bloqueio />
        </QueryClientProvider>
      );
    });

    estado.segurancaRead.mockReturnValue({
      data: dadosSeguranca,
      isPending: false,
      refetch: refetchMock,
    });

    const { rerender } = renderBloqueio();

    expect(screen.getByRole("alert")).toHaveTextContent("Muitas tentativas. Tente de novo em 15 min.");

    // Avança o relógio 20 min com timers parados (janela escondida / WebView2 com timers pausados)
    vi.setSystemTime(new Date("2026-10-21T12:20:00.000Z"));

    // Dispara visibilitychange quando a janela/aba volta a ficar visível
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(refetchMock).toHaveBeenCalled();
    expect(screen.queryByText(/muitas tentativas/i)).toBeNull();

    vi.useRealTimers();
  });

  it("ao voltar a ficar visível, o prazo vem do relógio mesmo se a releitura do Rust ainda não chegou", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-21T12:00:00.000Z"));
    estado.segurancaRead.mockReturnValue({
      data: { ativo: true, minutosAutoTrava: 15, bloqueadoSegundos: 900 },
      isPending: false,
      refetch: vi.fn(),
    });
    renderBloqueio();
    expect(screen.getByRole("alert")).toHaveTextContent("Muitas tentativas");

    vi.setSystemTime(new Date("2026-10-21T12:20:00.000Z"));
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(screen.queryByText(/muitas tentativas/i)).toBeNull();
    vi.useRealTimers();
  });

  it("o tick de 1 s calcula o que falta pelo relógio, não descontando 1 s por tick", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-21T12:00:00.000Z"));
    estado.segurancaRead.mockReturnValue({
      data: { ativo: true, minutosAutoTrava: 15, bloqueadoSegundos: 900 },
      isPending: false,
      refetch: vi.fn(),
    });
    renderBloqueio();
    expect(screen.getByRole("alert")).toHaveTextContent("15 min");

    // Timers parados por 10 min (janela escondida) e um único tick ao voltar
    vi.setSystemTime(new Date("2026-10-21T12:10:00.000Z"));
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(screen.getByRole("alert")).toHaveTextContent("Tente de novo em 5 min.");
    vi.useRealTimers();
  });

  it("(B-BLQ-4) sincroniza lockout sem chamar Date.now nem mutar estado durante o render", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-21T12:00:00.000Z"));
    estado.segurancaRead.mockReturnValue({
      data: { ativo: true, minutosAutoTrava: 15, bloqueadoSegundos: 60 },
      isPending: false,
      refetch: vi.fn(),
    });

    const spyDateNow = vi.spyOn(Date, "now");
    let chamadasAntesDoCommit = 0;

    render(
      <StrictMode>
        <QueryClientProvider client={criarQueryClient()}>
          <Profiler
            id="bloqueio-b-blq-4"
            onRender={() => {
              chamadasAntesDoCommit = spyDateNow.mock.calls.length;
            }}
          >
            <Bloqueio />
          </Profiler>
        </QueryClientProvider>
      </StrictMode>
    );

    expect(chamadasAntesDoCommit).toBe(0);
    expect(screen.getByRole("alert")).toHaveTextContent("Tente de novo em 1 min.");

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Tente de novo em 59 s.");

    spyDateNow.mockRestore();
    vi.useRealTimers();
  });

  it("(B-BLQ-5) desabilita botão Tentar de novo enquanto isFetching é true e evita cliques repetidos", () => {
    const refetch = vi.fn();
    estado.segurancaRead.mockReturnValue({
      data: undefined,
      isPending: false,
      isError: true,
      isFetching: true,
      refetch,
    });
    renderBloqueio();

    const botao = screen.getByRole("button", { name: /Tentar de novo|Tentando de novo/ });
    expect(botao).toHaveAttribute("aria-disabled", "true");
    expect(botao).toHaveTextContent("Tentando de novo…");
    fireEvent.click(botao);
    expect(refetch).not.toHaveBeenCalled();
  });

  it("limpa o alerta de lockout quando a contagem iniciada por onError chega a 0 s (B2-BLQ-1)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-25T12:00:00.000Z"));
    renderBloqueio();

    const { onError } = tentar("0000") as unknown as { onError: (e: unknown) => void };
    act(() => onError("Muitas tentativas. Tente de novo em 30 s."));
    expect(screen.getByRole("alert")).toHaveTextContent("Tente de novo em 30 s.");

    act(() => {
      vi.advanceTimersByTime(30_000);
    });

    expect(screen.queryByRole("alert")).toBeNull();
    vi.useRealTimers();
  });

  it("duplo clique síncrono em Tentar de novo dispara apenas um refetch (B2-BLQ-5)", () => {
    const refetch = vi.fn(() => new Promise(() => {}));
    estado.segurancaRead.mockReturnValue({
      data: undefined,
      isPending: false,
      isError: true,
      isFetching: false,
      refetch,
    });
    renderBloqueio();

    const botao = screen.getByRole("button", { name: "Tentar de novo" });
    fireEvent.click(botao);
    fireEvent.click(botao);

    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("libera nova tentativa em Tentar de novo após refetch anterior concluir (B2-BLQ-5)", async () => {
    let resolver: (() => void) | undefined;
    const refetch = vi.fn(
      () =>
        new Promise<void>((res) => {
          resolver = res;
        })
    );
    estado.segurancaRead.mockReturnValue({
      data: undefined,
      isPending: false,
      isError: true,
      isFetching: false,
      refetch,
    });
    renderBloqueio();

    const botao = screen.getByRole("button", { name: "Tentar de novo" });
    fireEvent.click(botao);
    fireEvent.click(botao);
    expect(refetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolver?.();
    });

    fireEvent.click(botao);
    expect(refetch).toHaveBeenCalledTimes(2);
  });

  it("INT-BLQ-3: no lockout após clique no botão Desbloquear, limpa a senha e devolve foco ao campo", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-27T12:00:00.000Z"));
    renderBloqueio();

    const campo = screen.getByLabelText("Senha");
    fireEvent.change(campo, { target: { value: "0000" } });
    const botao = screen.getByRole("button", { name: "Desbloquear" });
    botao.focus();
    expect(botao).toHaveFocus();
    fireEvent.click(botao);

    const [, callbacks] = estado.verificarMutate.mock.lastCall as [
      string,
      { onError: (e: unknown) => void },
    ];
    act(() => callbacks.onError("Muitas tentativas. Tente de novo em 30 s."));

    expect(campo).toHaveValue("");
    expect(campo).toHaveFocus();
    expect(botao).toBeDisabled();
    vi.useRealTimers();
  });

  it("INT-BLQ-4: anuncia entrada do lockout sem aria-live=off e silencia ticks de 1 s com aria-live=off", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-27T12:00:00.000Z"));
    renderBloqueio();

    const { onError } = tentar("0000") as unknown as { onError: (e: unknown) => void };
    act(() => onError("Muitas tentativas. Tente de novo em 30 s."));

    const alertaInicial = screen.getByRole("alert");
    expect(alertaInicial).toHaveTextContent("Tente de novo em 30 s.");
    expect(alertaInicial).not.toHaveAttribute("aria-live", "off");

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    const alertaTick = screen.getByRole("alert");
    expect(alertaTick).toHaveTextContent("Tente de novo em 29 s.");
    expect(alertaTick).toHaveAttribute("aria-live", "off");
    vi.useRealTimers();
  });

  it("INT-BLQ-7: expõe aria-invalid=true no erro de senha e limpa erro e aria-invalid ao digitar", () => {
    renderBloqueio();
    const campo = screen.getByLabelText("Senha");

    const { onSuccess } = tentar("0000");
    act(() => onSuccess(false));

    expect(campo).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toBeInTheDocument();

    fireEvent.change(campo, { target: { value: "1" } });
    expect(campo).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("INT-BLQ-8: durante carregamento inicial expõe role=status e aria-busy no formulário", () => {
    estado.segurancaRead.mockReturnValue({ data: undefined, isPending: true, refetch: vi.fn() });
    renderBloqueio();

    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Carregando proteção…");
    const form = screen.getByLabelText("Senha").closest("form")!;
    expect(form).toHaveAttribute("aria-busy", "true");
  });

  it("INT-BLQ-12: ícones decorativos Lock e KeyRound nas 3 vistas têm aria-hidden=true", () => {
    // Vista 1: bloqueio padrão
    estado.segurancaRead.mockReturnValue({
      data: { ativo: true, minutosAutoTrava: 15, recuperacaoAtiva: true },
      isPending: false,
      refetch: vi.fn(),
    });
    const { container, unmount } = renderBloqueio();
    const iconePrincipal = container.querySelector("main svg");
    expect(iconePrincipal).not.toBeNull();
    expect(iconePrincipal).toHaveAttribute("aria-hidden", "true");

    // Vista 2: painel recuperar
    fireEvent.click(screen.getByRole("button", { name: "Esqueci o PIN" }));
    const iconeRecuperar = container.querySelector("main svg");
    expect(iconeRecuperar).not.toBeNull();
    expect(iconeRecuperar).toHaveAttribute("aria-hidden", "true");
    unmount();

    // Vista 3: erro de leitura da segurança
    estado.segurancaRead.mockReturnValue({
      data: undefined,
      isPending: false,
      isError: true,
      refetch: vi.fn(),
    });
    const viewErro = renderBloqueio();
    const iconeErro = viewErro.container.querySelector("main svg");
    expect(iconeErro).not.toBeNull();
    expect(iconeErro).toHaveAttribute("aria-hidden", "true");
  });

  it("(Proposta B) Bloqueio OLED 1Password: halo radial, largura fluida max-w-sm, h1 text-xl, botão Mostrar/Ocultar embutido e Desbloquear h-10 rounded-xl", () => {
    estado.segurancaRead.mockReturnValue({
      data: { ativo: true, minutosAutoTrava: 15, recuperacaoAtiva: true },
      isPending: false,
      refetch: vi.fn(),
    });
    const { container, unmount } = renderBloqueio();

    const main = container.querySelector("main")!;
    expect(main.className).toContain("bg-[radial-gradient(circle_at_50%_32%,rgba(34,211,238,0.08),transparent_52%)]");

    const campo = screen.getByLabelText("Senha");
    const form = campo.closest("form")!;
    expect(form.className).toContain("w-full");
    expect(form.className).toContain("max-w-sm");
    expect(form.className).not.toContain("w-72");

    expect(screen.getByRole("heading", { level: 1 })).toHaveClass("text-xl", "font-semibold", "tracking-tight");
    expect(campo).toHaveClass("h-11", "rounded-xl", "bg-surface", "text-lg", "tracking-widest", "px-16", "text-center");

    const btnMostrar = screen.getByRole("button", { name: "Mostrar senha" });
    expect(btnMostrar).toHaveAttribute("aria-controls", campo.id);
    expect(Boolean(campo.compareDocumentPosition(btnMostrar) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(btnMostrar.className).toContain("min-h-6");
    expect(campo).toHaveAttribute("type", "password");

    fireEvent.click(btnMostrar);
    expect(campo).toHaveAttribute("type", "text");
    expect(screen.getByRole("button", { name: "Ocultar senha" })).toHaveTextContent("Ocultar");

    expect(screen.getByRole("button", { name: "Desbloquear" })).toHaveClass("h-10", "rounded-xl");

    fireEvent.click(screen.getByRole("button", { name: "Esqueci o PIN" }));
    const formRecuperar = screen.getByRole("heading", { level: 1, name: "Recuperar o PIN" }).closest("form")!;
    expect(formRecuperar.className).toContain("w-full");
    expect(formRecuperar.className).toContain("max-w-sm");
    expect(formRecuperar.className).not.toContain("w-80");
    unmount();

    estado.segurancaRead.mockReturnValue({
      data: undefined,
      isPending: false,
      isError: true,
      refetch: vi.fn(),
    });
    const viewErro = renderBloqueio();
    const boxErro = viewErro.getByRole("heading", { level: 1 }).parentElement!.parentElement!;
    expect(boxErro.className).toContain("w-full");
    expect(boxErro.className).toContain("max-w-sm");
    expect(boxErro.className).not.toContain("w-72");
  });

  it("refetch obsoleto que resolve após novo lockout em onError não limpa o novo lockout", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-27T12:00:00.000Z"));

    let resolverRefetch!: () => void;
    let dadosSeguranca: { ativo: boolean; minutosAutoTrava: number; bloqueadoSegundos: number | null } = {
      ativo: true,
      minutosAutoTrava: 15,
      bloqueadoSegundos: 30,
    };

    const refetchMock = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolverRefetch = () => {
            dadosSeguranca = { ...dadosSeguranca, bloqueadoSegundos: null };
            estado.segurancaRead.mockReturnValue({
              data: dadosSeguranca,
              isPending: false,
              refetch: refetchMock,
            });
            rerender(
              <QueryClientProvider client={criarQueryClient()}>
                <Bloqueio />
              </QueryClientProvider>
            );
            resolve();
          };
        })
    );

    estado.segurancaRead.mockReturnValue({
      data: dadosSeguranca,
      isPending: false,
      refetch: refetchMock,
    });

    const { rerender } = renderBloqueio();
    expect(screen.getByRole("alert")).toHaveTextContent("Tente de novo em 30 s.");

    // Lockout de 30 s expira -> dispara refetch() em voo
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(refetchMock).toHaveBeenCalledTimes(1);

    // Usuário tenta de novo enquanto refetch antigo ainda está em voo e leva novo lockout de 60 s
    const { onError } = tentar("0000") as unknown as { onError: (e: unknown) => void };
    act(() => onError("Muitas tentativas. Tente de novo em 1 min."));
    expect(screen.getByRole("alert")).toHaveTextContent("Tente de novo em 1 min.");

    // Refetch obsoleto do lockout anterior resolve com bloqueadoSegundos: null
    await act(async () => {
      resolverRefetch();
    });

    // O novo lockout de 1 min DEVE permanecer ativo
    expect(screen.getByRole("alert")).toHaveTextContent("Tente de novo em 1 min.");
    expect(screen.getByRole("button", { name: "Desbloquear" })).toBeDisabled();

    vi.useRealTimers();
  });
});
