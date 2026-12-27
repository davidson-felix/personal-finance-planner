import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCtrlZDesfazer } from "@/lib/desfazerProtecao";
import { chamadasDe, PIN_DE_TESTE, reiniciarIpc } from "@/test/protecaoIpc";
import { ativarComTeclado, assentar, digitarPin } from "@/test/protecaoRender";
import { SecaoProtecao } from "./SecaoProtecao";

/* Desfazer de 5 s e Ctrl+Z (T-UX12…T-UX14). Ligar não oferece desfazer: desfazer seria desligar, e desligar pede PIN. */

const { toastMock } = vi.hoisted(() => ({
  toastMock: Object.assign(vi.fn(), { success: vi.fn(() => "id-toast"), error: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@/lib/tauri", async (importarOriginal) => {
  const original = await importarOriginal<typeof import("@/lib/tauri")>();
  const { responder } = await import("@/test/protecaoIpc");
  return {
    ...original,
    invokeCommand: responder,
    invokeProtecao: (cmd: string, args?: Record<string, unknown>) =>
      responder(cmd, args).catch((erro: unknown) => {
        throw original.comoErroDeProtecao(erro);
      }),
  };
});

interface OpcoesDoToast {
  duration: number;
  action?: { label: string; onClick: () => void };
}
const ultimoToast = () => {
  const chamadas = toastMock.success.mock.calls as unknown as [string, OpcoesDoToast][];
  return chamadas[chamadas.length - 1];
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  reiniciarIpc((s) => {
    s.modoPrivacidade.ativo = true;
    s.camadasLigadas = 2;
  });
  toastMock.success.mockClear();
  toastMock.error.mockClear();
  toastMock.dismiss.mockClear();
});
afterEach(() => vi.useRealTimers());

const interruptor = (nome: string) => screen.getByRole("switch", { name: nome });

function ProtecaoComCtrlZ() {
  useCtrlZDesfazer();
  return <SecaoProtecao parte="basico" />;
}

function montarSecaoProtecaoBasico() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <ProtecaoComCtrlZ />
    </QueryClientProvider>,
  );
}

async function desligarEsconderValores() {
  montarSecaoProtecaoBasico();
  await assentar();
  act(() => interruptor("Esconder valores").focus());
  await act(async () => ativarComTeclado(document.activeElement as HTMLElement));
  digitarPin(screen.getByLabelText("PIN para desligar"), PIN_DE_TESTE);
  await act(async () => fireEvent.submit(screen.getByLabelText("PIN para desligar").closest("form") as HTMLFormElement));
  await assentar();
}

describe("desfazer da Proteção", () => {
  it("T-UX12: desligar oferece Desfazer por 5 s; o clique religa sem pedir PIN", async () => {
    await desligarEsconderValores();

    const [mensagem, opcoes] = ultimoToast();
    expect(mensagem).toBe("Esconder valores: desligado.");
    expect(opcoes.duration).toBe(5000);
    expect(opcoes.action?.label).toBe("Desfazer");
    expect(interruptor("Esconder valores")).toHaveAttribute("aria-checked", "false");

    await act(async () => opcoes.action?.onClick());
    await assentar();

    const chamadas = chamadasDe("protecao_camada_alternar");
    const religar = chamadas[chamadas.length - 1].args as { requisicao: Record<string, unknown> };
    expect(religar.requisicao).toEqual({ camada: "modoPrivacidade", ativar: true });
    expect(interruptor("Esconder valores")).toHaveAttribute("aria-checked", "true");
  });

  it("T-UX12: Ctrl+Z dentro dos 5 s religa; passados 5 s não faz nada", async () => {
    await desligarEsconderValores();

    await act(async () => vi.advanceTimersByTime(5_100));
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    await assentar();
    expect(interruptor("Esconder valores")).toHaveAttribute("aria-checked", "false");

    await desligarEsconderValoresDeNovo();
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    await assentar();
    expect(interruptor("Esconder valores")).toHaveAttribute("aria-checked", "true");
  });

  it("T-UX12: ligar não mostra Desfazer", async () => {
    reiniciarIpc();
    montarSecaoProtecaoBasico();
    await assentar();

    act(() => interruptor("Esconder valores").focus());
    await act(async () => ativarComTeclado(document.activeElement as HTMLElement));
    await assentar();

    const [mensagem, opcoes] = ultimoToast();
    expect(mensagem).toBe("Esconder valores: ligado.");
    expect(opcoes.action).toBeUndefined();
  });

  it("T-UX13: Ctrl+Z com o foco num campo de texto não é roubado", async () => {
    await desligarEsconderValores();
    const campo = document.createElement("input");
    document.body.append(campo);
    campo.focus();

    const livre = fireEvent.keyDown(campo, { key: "z", ctrlKey: true });
    await assentar();

    expect(livre).toBe(true);
    expect(interruptor("Esconder valores")).toHaveAttribute("aria-checked", "false");
    campo.remove();
  });

  it("T-UX14: sucesso de ligar some em 1,5 s e uma opção fina (minutos) tem Desfazer de 5 s", async () => {
    reiniciarIpc((s) => {
      s.bloqueioInatividade.ativo = true;
      s.camadasLigadas = 2;
    });
    montarSecaoProtecaoBasico();
    await assentar();
    act(() => interruptor("Esconder valores").focus());
    await act(async () => ativarComTeclado(document.activeElement as HTMLElement));
    await assentar();
    expect(ultimoToast()[1]).toEqual({ duration: 2000 });

    const select = screen.getByLabelText("Minutos até trancar") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "5" } });
    await assentar();

    const [mensagem, opcoes] = ultimoToast();
    expect(mensagem).toBe("Travar após 5 min.");
    expect(opcoes.duration).toBe(5000);
    await act(async () => opcoes.action?.onClick());
    await assentar();
    expect(select.value).toBe("15");
  });
});

async function desligarEsconderValoresDeNovo() {
  // O desfazer anterior expirou e religou nada: religa a camada pela tela e desliga outra vez.
  act(() => interruptor("Esconder valores").focus());
  await act(async () => ativarComTeclado(document.activeElement as HTMLElement));
  await assentar();
  act(() => interruptor("Esconder valores").focus());
  await act(async () => ativarComTeclado(document.activeElement as HTMLElement));
  digitarPin(screen.getByLabelText("PIN para desligar"), PIN_DE_TESTE);
  await act(async () =>
    fireEvent.submit(screen.getByLabelText("PIN para desligar").closest("form") as HTMLFormElement),
  );
  await assentar();
}
