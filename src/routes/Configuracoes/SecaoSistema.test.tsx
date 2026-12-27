import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { desfazerUltima, limparDesfazerPendente } from "@/lib/desfazerProtecao";
import { useAplicarPreferenciasInterface } from "@/hooks/useSistema";
import { SecaoSistema } from "./SecaoSistema";

const { invokeCommandMock, toastMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  toastMock: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({ toast: toastMock }));

function Aplicador() {
  useAplicarPreferenciasInterface();
  return null;
}

function renderizar(respostas: Record<string, unknown>, parte: "interface" | "autostart" = "interface") {
  invokeCommandMock.mockImplementation((comando: string) => Promise.resolve(respostas[comando]));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Aplicador />
      <SecaoSistema parte={parte} />
    </QueryClientProvider>,
  );
}

const PADRAO = {
  autostart_ler: false,
  interface_preferencias_ler: { compacto: false, essencial: false },
};

describe("SecaoSistema", () => {
  afterEach(() => {
    limparDesfazerPendente();
    invokeCommandMock.mockReset();
    toastMock.error.mockReset();
  });

  it("ligar o só o essencial grava a preferência e marca o <html>", async () => {
    renderizar({ ...PADRAO, interface_preferencia_definir: undefined });
    const interruptor = await screen.findByRole("switch", { name: /Só o essencial/ });
    await waitFor(() => expect(interruptor).not.toBeDisabled());

    fireEvent.click(interruptor);

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("interface_preferencia_definir", {
        preferencia: "essencial",
        ligado: true,
      }),
    );
    await waitFor(() => expect(document.documentElement.dataset.essencial).toBe("on"));
  });

  it("aplica o modo compacto gravado ao abrir", async () => {
    renderizar({ ...PADRAO, interface_preferencias_ler: { compacto: true, essencial: false } });
    await waitFor(() => expect(document.documentElement.dataset.densidade).toBe("compacta"));
  });

  it("avisa quando o Windows recusa iniciar com o sistema", async () => {
    renderizar({ ...PADRAO, autostart_definir: { ok: false, erro: "O Windows recusou: acesso negado", ativo: false } }, "autostart");
    const interruptor = await screen.findByRole("switch", { name: /Abrir junto com o Windows/ });
    await waitFor(() => expect(interruptor).not.toBeDisabled());

    fireEvent.click(interruptor);

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledTimes(1));
    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("acesso negado"),
      expect.objectContaining({ duration: Infinity, closeButton: true }),
    );
  });

  it("INT-CFG-C11: dois cliques síncronos no autostart disparam 1 IPC, atualizam otimisticamente e revertem em erro", async () => {
    let resolver: (v: unknown) => void = () => {};
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "autostart_ler") return Promise.resolve(false);
      if (comando === "autostart_definir") {
        return new Promise((res) => {
          resolver = res;
        });
      }
      return Promise.resolve(PADRAO.interface_preferencias_ler);
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SecaoSistema parte="autostart" />
      </QueryClientProvider>,
    );

    const interruptor = await screen.findByRole("switch", { name: /Abrir junto com o Windows/ });
    await waitFor(() => expect(interruptor).not.toBeDisabled());
    expect(interruptor).toHaveAttribute("aria-checked", "false");

    fireEvent.click(interruptor);
    fireEvent.click(interruptor);

    expect(interruptor).toHaveAttribute("aria-checked", "true");
    await waitFor(() =>
      expect(invokeCommandMock.mock.calls.filter(([cmd]) => cmd === "autostart_definir")).toHaveLength(1),
    );

    resolver({ ok: false, erro: "recusado", ativo: false });
    await waitFor(() => expect(interruptor).toHaveAttribute("aria-checked", "false"));
  });

  it("(REV-TS-2b) Ctrl+Z (oferecerDesfazer) é ignorado enquanto autostart está em voo", async () => {
    let chamadas = 0;
    let resolverSegundo!: (v: unknown) => void;
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "autostart_ler") return Promise.resolve(false);
      if (cmd === "autostart_definir") {
        chamadas++;
        if (chamadas === 1) return Promise.resolve({ ok: true, ativo: true });
        return new Promise((res) => { resolverSegundo = res; });
      }
      return Promise.resolve(PADRAO.interface_preferencias_ler);
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SecaoSistema parte="autostart" />
      </QueryClientProvider>,
    );

    const interruptor = await screen.findByRole("switch", { name: /Abrir junto com o Windows/ });
    await waitFor(() => expect(interruptor).not.toBeDisabled());

    fireEvent.click(interruptor);
    await waitFor(() => expect(chamadas).toBe(1));

    fireEvent.click(interruptor);
    await waitFor(() => expect(chamadas).toBe(2));
    expect(interruptor).toHaveAttribute("aria-checked", "false");

    desfazerUltima();
    expect(chamadas).toBe(2);
    expect(interruptor).toHaveAttribute("aria-checked", "false");

    resolverSegundo({ ok: true, ativo: false });
  });
});
