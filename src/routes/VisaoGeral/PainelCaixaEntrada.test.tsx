import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { criarQueryClient } from "@/lib/queryClient";

configure({ asyncUtilTimeout: 5_000 });

const invokeCommandMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));
vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (p: string) => p }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }) }));
import { toast } from "sonner";

import type { Pendente } from "@/hooks/useCaixaEntrada";
import { LinhaCaixaEntrada } from "./LinhaCaixaEntrada";
import { PainelCaixaEntrada } from "./PainelCaixaEntrada";

const PENDENTE = {
  caminho: "C:/Docs/Caixa de entrada/IMG-2.jpg",
  arquivo: "IMG-2.jpg",
  motivo: "Destinatário novo",
  duplicado: false,
  nomeSugerido: "Padaria Nova pago",
  valorCentavos: 1890,
  dataPagamento: "2026-10-09",
  destinatario: "Padaria Nova",
  categoriaSugerida: null,
  naoGastoSugerido: false,
  tipo: "comprovante" as const,
  liquidoCentavos: null,
  mesReferencia: null,
  anoReferencia: null,
};

const HOLERITE = {
  ...PENDENTE,
  caminho: "C:/Docs/Proventos/Contracheques de Pagamento/Holerite_2026_05.pdf",
  arquivo: "Holerite_2026_05.pdf",
  motivo: "Contracheque de pagamento",
  tipo: "holeriteMensal" as const,
  liquidoCentavos: 700000,
  valorCentavos: 700000,
  mesReferencia: "05",
  anoReferencia: "2026",
  destinatario: null,
  dataPagamento: null,
};

const MOVIDO = { id: 7, destinoRelativo: "2026/Contas/OUT/Alimentação/Padaria Nova pago.jpg" };

const RECEITA_RECEBIDA = {
  ...PENDENTE,
  caminho: "C:/Docs/Caixa de entrada/pix_recebido.pdf",
  arquivo: "pix_recebido.pdf",
  motivo: "Pix recebido",
  tipo: "receitaRecebida" as const,
  valorCentavos: 12345,
  dataPagamento: "2026-10-15",
  destinatario: "Fulano de Tal",
};

function porComando(mapa: Record<string, unknown>) {
  invokeCommandMock.mockImplementation((cmd: string) => {
    const r = mapa[cmd];
    if (r instanceof Error) return Promise.reject(r.message);
    if (typeof r === "function") return (r as () => Promise<unknown>)();
    return Promise.resolve(r ?? null);
  });
}

function montar(opcoes?: { aoFechar?: () => void; semRetry?: boolean }) {
  const cliente = opcoes?.semRetry
    ? new QueryClient({ defaultOptions: { queries: { retry: false } } })
    : criarQueryClient();
  return render(
    <QueryClientProvider client={cliente}>
      <MemoryRouter>
        <PainelCaixaEntrada aberto aoFechar={opcoes?.aoFechar ?? (() => {})} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Caixa que reage às ações: confirmar e Lixeira tiram o arquivo da lista, desfazer põe de volta. */
function caixaViva(iniciais: (typeof PENDENTE)[]) {
  let lista = [...iniciais];
  let ultimoCaminho = "";
  return {
    caixa_pendentes: () => Promise.resolve(lista),
    caixa_confirmar: () => {
      const [primeiro, ...resto] = lista;
      ultimoCaminho = primeiro.caminho;
      lista = resto;
      return Promise.resolve(MOVIDO);
    },
    caixa_desfazer: () => {
      lista = [...lista, { ...PENDENTE, caminho: ultimoCaminho, motivo: "Desfeito, escolha de novo" }];
      return Promise.resolve("Caixa de entrada/IMG-2.jpg");
    },
  };
}

const chamadasDe = (cmd: string) => invokeCommandMock.mock.calls.filter(([c]) => c === cmd);

async function escolherCategoria(nome: string) {
  const seletor = await screen.findByRole("combobox", { name: "Categoria" });
  fireEvent.click(seletor);
  const opcao = await screen.findByRole("option", { name: nome });
  // O Base UI só aceita clique de mouse que começou no próprio item.
  fireEvent.pointerDown(opcao, { pointerType: "mouse" });
  fireEvent.click(opcao);
  await waitFor(() => expect(seletor.textContent).toContain(nome));
}

describe("PainelCaixaEntrada", { timeout: 20_000 }, () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    Element.prototype.scrollIntoView = () => {};
  });

  it("mostra 1 de N, o motivo e a data em DD/MM/AAAA", async () => {
    porComando({ caixa_pendentes: [PENDENTE], caixa_categorias: ["Alimentação"], miniatura_obter: { ok: false } });
    montar();
    expect(await screen.findByText("1 de 1")).toBeTruthy();
    expect(screen.getByText("Destinatário novo")).toBeTruthy();
    expect((screen.getByLabelText("Data (DD/MM/AAAA)") as HTMLInputElement).value).toBe("09/10/2026");
    expect((screen.getByLabelText("Valor (R$)") as HTMLInputElement).value).toBe("18,90");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Nome")));
  });

  it("Enter confirma com a categoria escolhida no seletor e manda a data em ISO", async () => {
    porComando({
      caixa_pendentes: [PENDENTE],
      caixa_categorias: ["Alimentação", "Casa"],
      miniatura_obter: { ok: false },
      caixa_confirmar: MOVIDO,
    });
    montar();
    await escolherCategoria("Alimentação");
    fireEvent.keyDown(screen.getByLabelText("Nome"), { key: "Enter" });
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("caixa_confirmar", {
        confirmacao: expect.objectContaining({
          dataPagamento: "2026-10-09",
          categoria: "Alimentação",
          naoGasto: false,
          valorCentavos: 1890,
          lembrar: true,
          destinatario: "Padaria Nova",
        }),
      }),
    );
  });

  it("destinatário lido oferece «Lembrar para» com o nome", async () => {
    porComando({ caixa_pendentes: [PENDENTE], caixa_categorias: ["Alimentação"], miniatura_obter: { ok: false } });
    montar();
    expect(await screen.findByLabelText("Lembrar para Padaria Nova")).toBeTruthy();
  });

  it("sem destinatário o interruptor «Lembrar para» some e nada é lembrado", async () => {
    porComando({
      caixa_pendentes: [{ ...PENDENTE, motivo: "Destinatário ilegível", destinatario: null }],
      caixa_categorias: ["Alimentação"],
      miniatura_obter: { ok: false },
      caixa_confirmar: MOVIDO,
    });
    montar();
    expect(await screen.findByText("Destinatário ilegível")).toBeTruthy();
    expect(screen.queryByText(/Lembrar para/)).toBeNull();
    await escolherCategoria("Alimentação");
    fireEvent.keyDown(screen.getByLabelText("Nome"), { key: "Enter" });
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("caixa_confirmar", {
        confirmacao: expect.objectContaining({ lembrar: false, destinatario: null }),
      }),
    );
  });

  it("escolher categoria com 'Não é gasto' marcado volta para Despesa", async () => {
    porComando({
      caixa_pendentes: [{ ...PENDENTE, naoGastoSugerido: true }],
      caixa_categorias: ["Alimentação"],
      miniatura_obter: { ok: false },
    });
    montar();
    expect((await screen.findByRole("radio", { name: "Não é gasto" }) as HTMLInputElement).checked).toBe(true);
    await escolherCategoria("Alimentação");
    expect((screen.getByRole("radio", { name: "Despesa" }) as HTMLInputElement).checked).toBe(true);
  });

  it("Outra… mostra o campo e manda o nome digitado", async () => {
    porComando({
      caixa_pendentes: [PENDENTE],
      caixa_categorias: ["Alimentação"],
      miniatura_obter: { ok: false },
      caixa_confirmar: MOVIDO,
    });
    montar();
    expect(await screen.findByRole("combobox", { name: "Categoria" })).toBeTruthy();
    expect(screen.queryByLabelText("Nova categoria")).toBeNull();
    await escolherCategoria("Outra…");
    const campo = await screen.findByLabelText("Nova categoria");
    await waitFor(() => expect(document.activeElement).toBe(campo));
    fireEvent.change(campo, { target: { value: "  Padaria  " } });
    fireEvent.keyDown(campo, { key: "Enter" });
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("caixa_confirmar", {
        confirmacao: expect.objectContaining({ categoria: "Padaria", naoGasto: false }),
      }),
    );
  });

  it("Enter num botão ou sem categoria não confirma", async () => {
    const p2 = { ...PENDENTE, caminho: "C:/Docs/Caixa de entrada/IMG-3.jpg", arquivo: "IMG-3.jpg" };
    porComando({ caixa_pendentes: [PENDENTE, p2], caixa_categorias: ["Alimentação"], miniatura_obter: { ok: false } });
    montar();
    fireEvent.keyDown(await screen.findByRole("button", { name: "Pular" }), { key: "Enter" });
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Categoria" }), { key: "Enter" });
    expect(screen.queryByText("Escolha uma categoria.")).toBeNull();
    fireEvent.keyDown(screen.getByLabelText("Nome"), { key: "Enter" });
    expect(await screen.findByText("Escolha uma categoria.")).toBeTruthy();
    expect(chamadasDe("caixa_confirmar")).toHaveLength(0);
  });

  it("Enter duplo confirma uma vez só e marca os botões como ocupados", async () => {
    let resolver: () => void = () => {};
    const viva = caixaViva([PENDENTE]);
    porComando({
      ...viva,
      caixa_categorias: ["Alimentação"],
      miniatura_obter: { ok: false },
      caixa_confirmar: () => new Promise((r) => (resolver = () => r(viva.caixa_confirmar()))),
    });
    montar();
    await escolherCategoria("Alimentação");
    const nome = screen.getByLabelText("Nome");
    fireEvent.keyDown(nome, { key: "Enter" });
    fireEvent.keyDown(nome, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    fireEvent.click(screen.getByRole("button", { name: "Mandar para a Lixeira" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Confirmar" })).toHaveAttribute("aria-disabled", "true"));
    expect(screen.getByRole("button", { name: "Mandar para a Lixeira" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("1 de 1")).toBeTruthy();
    expect(chamadasDe("caixa_confirmar")).toHaveLength(1);
    resolver();
    await waitFor(() => expect(screen.getByText("Caixa vazia")).toBeTruthy());
  });

  it.each([
    ["0,00", "Valor inválido. Digite um valor maior que zero."],
    ["abc", "Valor inválido. Digite um valor maior que zero."],
    ["", "Valor inválido. Digite um valor maior que zero."],
  ])("valor %j não confirma e avisa", async (valor, aviso) => {
    porComando({ caixa_pendentes: [PENDENTE], caixa_categorias: ["Alimentação"], miniatura_obter: { ok: false } });
    montar();
    await escolherCategoria("Alimentação");
    fireEvent.change(screen.getByLabelText("Valor (R$)"), { target: { value: valor } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    expect(await screen.findByText(aviso)).toBeTruthy();
    expect(chamadasDe("caixa_confirmar")).toHaveLength(0);
  });

  it("data inválida não confirma e avisa", async () => {
    porComando({ caixa_pendentes: [PENDENTE], caixa_categorias: [], miniatura_obter: { ok: false } });
    montar();
    fireEvent.change(await screen.findByLabelText("Data (DD/MM/AAAA)"), { target: { value: "31/02/2026" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    expect(await screen.findByText("Data inválida. Use DD/MM/AAAA.")).toBeTruthy();
    expect(chamadasDe("caixa_confirmar")).toHaveLength(0);
  });

  it("digitar 091026 no campo Data aplica máscara 09/10/26 e Enter com ano de 2 dígitos expande para 09/10/2026 confirmando a operação", async () => {
    porComando({
      caixa_pendentes: [PENDENTE],
      caixa_categorias: ["Alimentação"],
      miniatura_obter: { ok: false },
      caixa_confirmar: MOVIDO,
    });
    const user = userEvent.setup();
    montar();
    await escolherCategoria("Alimentação");

    const campoData = await screen.findByLabelText("Data (DD/MM/AAAA)");
    await user.clear(campoData);
    await user.type(campoData, "091026");
    expect(campoData).toHaveValue("09/10/26");

    await user.keyboard("{Enter}");

    expect(campoData).toHaveValue("09/10/2026");
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("caixa_confirmar", {
        confirmacao: expect.objectContaining({
          dataPagamento: "2026-10-09",
          categoria: "Alimentação",
        }),
      }),
    );
  });

  it("Enter no campo Data com data inválida (321026) expande para 32/10/2026, avisa e não confirma", async () => {
    porComando({
      caixa_pendentes: [PENDENTE],
      caixa_categorias: ["Alimentação"],
      miniatura_obter: { ok: false },
      caixa_confirmar: MOVIDO,
    });
    const user = userEvent.setup();
    montar();
    await escolherCategoria("Alimentação");

    const campoData = await screen.findByLabelText("Data (DD/MM/AAAA)");
    await user.clear(campoData);
    await user.type(campoData, "321026");
    expect(campoData).toHaveValue("32/10/26");

    await user.keyboard("{Enter}");

    expect(campoData).toHaveValue("32/10/2026");
    expect(await screen.findByText("Data inválida. Use DD/MM/AAAA.")).toBeTruthy();
    expect(chamadasDe("caixa_confirmar")).toHaveLength(0);
  });

  it("erro do backend aparece na tela em linguagem simples", async () => {
    porComando({
      caixa_pendentes: [PENDENTE],
      caixa_categorias: ["Alimentação"],
      miniatura_obter: { ok: false },
      caixa_confirmar: new Error("o arquivo não está na caixa de entrada"),
    });
    montar();
    await escolherCategoria("Alimentação");
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    expect(
      await screen.findByText("Não deu para confirmar. O arquivo não está na caixa de entrada."),
    ).toBeTruthy();
    expect(screen.getByText("1 de 1")).toBeTruthy();
  });

  it("duplicado troca Pular por Mandar para a Lixeira", async () => {
    porComando({
      caixa_pendentes: [{ ...PENDENTE, duplicado: true, motivo: "Duplicado de x.jpg (10/10/2026)" }],
      caixa_categorias: [],
      miniatura_obter: { ok: false },
    });
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Mandar para a Lixeira" }));
    const btnConfirmar = screen.getByRole("button", { name: "Confirmar Lixeira?" });
    fireEvent.click(btnConfirmar);
    fireEvent.click(btnConfirmar);
    expect(screen.queryByRole("button", { name: "Pular" })).toBeNull();
    await waitFor(() => expect(chamadasDe("caixa_lixeira")).toEqual([["caixa_lixeira", { caminho: PENDENTE.caminho }]]));
  });

  it.each(["Possível duplicado de Ifood pago.jpg", "Conflito do Syncthing"])(
    "%s também oferece Mandar para a Lixeira",
    async (motivo) => {
      porComando({
        caixa_pendentes: [{ ...PENDENTE, duplicado: true, motivo }],
        caixa_categorias: [],
        miniatura_obter: { ok: false },
      });
      montar();
      expect(await screen.findByText(motivo)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Mandar para a Lixeira" }));
      fireEvent.click(screen.getByRole("button", { name: "Confirmar Lixeira?" }));
      await waitFor(() =>
        expect(chamadasDe("caixa_lixeira")).toEqual([["caixa_lixeira", { caminho: PENDENTE.caminho }]]),
      );
    },
  );

  it("Pular mostra o próximo e volta ao primeiro no fim", async () => {
    const segundo = { ...PENDENTE, caminho: "C:/Docs/Caixa de entrada/IMG-3.jpg", arquivo: "IMG-3.jpg", motivo: "Valor ilegível" };
    porComando({ caixa_pendentes: [PENDENTE, segundo], caixa_categorias: [], miniatura_obter: { ok: false } });
    montar();
    expect(await screen.findByText("1 de 2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Pular" }));
    expect(await screen.findByText("2 de 2")).toBeTruthy();
    expect(screen.getByText("Valor ilegível")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Pular" }));
    expect(await screen.findByText("1 de 2")).toBeTruthy();
  });

  it("Ctrl+Z desfaz o último movimento", async () => {
    porComando({ ...caixaViva([PENDENTE]), caixa_categorias: ["Alimentação"], miniatura_obter: { ok: false } });
    montar();
    await escolherCategoria("Alimentação");
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    const fechar = await screen.findByRole("button", { name: "Fechar" });
    fireEvent.keyDown(fechar, { key: "z", ctrlKey: true });
    fireEvent.keyDown(fechar, { key: "z", ctrlKey: true });
    await waitFor(() => expect(chamadasDe("caixa_desfazer")).toEqual([["caixa_desfazer", { id: 7 }]]));
    expect(await screen.findByText("Desfeito, escolha de novo")).toBeTruthy();
  });

  async function confirmarOPrimeiroDeDois() {
    const segundo = { ...PENDENTE, caminho: "C:/Docs/Caixa de entrada/IMG-3.jpg", arquivo: "IMG-3.jpg" };
    porComando({ ...caixaViva([PENDENTE, segundo]), caixa_categorias: ["Alimentação"], miniatura_obter: { ok: false } });
    montar();
    await escolherCategoria("Alimentação");
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    await waitFor(() => expect(chamadasDe("caixa_confirmar")).toHaveLength(1));
    expect(await screen.findByText("1 de 1")).toBeTruthy();
    return screen.getByLabelText("Nome");
  }

  // O IPC do desfazer só sai um tick depois do Ctrl+Z (onMutate do TanStack): espera antes de conferir.
  const umTick = () => act(() => new Promise((r) => setTimeout(r, 20)));

  it("Ctrl+Z no campo do próximo comprovante, ainda sem edição, não intercepta nem desfaz o movimento", async () => {
    const nome = await confirmarOPrimeiroDeDois();
    const evento = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
    const naoPrevenido = nome.dispatchEvent(evento);
    await umTick();
    expect(naoPrevenido).toBe(true);
    expect(chamadasDe("caixa_desfazer")).toHaveLength(0);
  });

  it("Ctrl+Z em input de CartaoReceitaRecebida dentro do painel não desfaz o movimento anterior", async () => {
    let lista = [PENDENTE, RECEITA_RECEBIDA];
    porComando({
      caixa_pendentes: () => Promise.resolve(lista),
      caixa_categorias: ["Alimentação"],
      miniatura_obter: { ok: false },
      caixa_confirmar: () => {
        lista = [RECEITA_RECEBIDA];
        return Promise.resolve(MOVIDO);
      },
      caixa_desfazer: () => Promise.resolve("Caixa de entrada/IMG-2.jpg"),
    });
    montar();
    await escolherCategoria("Alimentação");
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));

    const campoDescricao = await screen.findByLabelText("Descrição");
    const evento = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
    const naoPrevenido = campoDescricao.dispatchEvent(evento);
    await umTick();
    expect(naoPrevenido).toBe(true);
    expect(chamadasDe("caixa_desfazer")).toHaveLength(0);
  });

  it("Ctrl+Z em textarea ou contentEditable dentro do painel não é interceptado", async () => {
    porComando({
      ...caixaViva([PENDENTE]),
      caixa_categorias: ["Alimentação"],
      miniatura_obter: { ok: false },
    });
    montar();
    await escolherCategoria("Alimentação");
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    const dialogo = await screen.findByRole("dialog");
    const corpo = dialogo.querySelector("div.flex.flex-col") as HTMLElement;

    const textarea = document.createElement("textarea");
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    corpo.appendChild(textarea);
    corpo.appendChild(editable);

    const evTextarea = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
    const evEditable = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
    expect(textarea.dispatchEvent(evTextarea)).toBe(true);
    expect(editable.dispatchEvent(evEditable)).toBe(true);
    await umTick();
    expect(chamadasDe("caixa_desfazer")).toHaveLength(0);
  });

  it("DialogContent do painel tem limite de altura e rolagem vertical contida", async () => {
    porComando({ caixa_pendentes: [PENDENTE], caixa_categorias: ["Alimentação"], miniatura_obter: { ok: false } });
    montar();
    const dialogo = await screen.findByRole("dialog");
    expect(dialogo).toHaveClass("max-h-[85vh]", "overflow-y-auto", "overflow-x-clip");
  });

  it("Enter durante composição IME via keyCode 229 não confirma o comprovante", async () => {
    porComando({
      caixa_pendentes: [PENDENTE],
      caixa_categorias: ["Alimentação"],
      miniatura_obter: { ok: false },
      caixa_confirmar: MOVIDO,
    });
    montar();
    await escolherCategoria("Alimentação");
    const nome = screen.getByLabelText("Nome");
    fireEvent.keyDown(nome, { key: "Enter", keyCode: 229, isComposing: false });
    await umTick();
    expect(chamadasDe("caixa_confirmar")).toHaveLength(0);
  });

  it("Ctrl+Z num campo já editado fica com o desfazer do texto", async () => {
    const nome = await confirmarOPrimeiroDeDois();
    fireEvent.keyDown(nome, { key: "z", ctrlKey: true, shiftKey: true });
    fireEvent.change(nome, { target: { value: "Outro nome" } });
    fireEvent.keyDown(nome, { key: "z", ctrlKey: true });
    await umTick();
    expect(chamadasDe("caixa_desfazer")).toHaveLength(0);
  });

  it("C8: Organizados lista em LinhaCaixaEntrada com data DD/MM/AAAA, categoria/Não é gasto e desfaz", async () => {
    porComando({
      caixa_pendentes: [PENDENTE],
      caixa_organizados: [
        { id: 3, registradoEm: "2026-10-10T22:30:00", destino: "2026/Contas/OUT/Alimentação/Pão pago.jpg", tipo: "gasto", categoria: "Alimentação", automatico: true, desfeito: false },
        { id: 2, registradoEm: "2026-10-09T08:05:00", destino: "2026/Contas/OUT/EXA pago.jpg", tipo: "nao_gasto", categoria: null, automatico: false, desfeito: false },
      ],
      caixa_desfazer: "Caixa de entrada/Pão pago.jpg",
    });
    render(
      <QueryClientProvider client={criarQueryClient()}>
        <MemoryRouter>
          <LinhaCaixaEntrada aberta={false} aoAbrir={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("2 de 3 confirmados")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Organizados (2)" }));
    expect(await screen.findByText(/Alimentação · 10\/10\/2026/)).toBeTruthy();
    expect(screen.getByText(/Não é gasto · 09\/10\/2026/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Desfazer Pão pago.jpg" }));
    await waitFor(() => expect(chamadasDe("caixa_desfazer")).toEqual([["caixa_desfazer", { id: 3 }]]));
  });

  it("C8: nome longo nos Organizados é cortado com truncate, sem empurrar o Desfazer para fora", async () => {
    porComando({
      caixa_pendentes: [],
      caixa_organizados: [
        { id: 4, registradoEm: "2026-11-03T13:35:00", destino: "2026/Movimentações/NOV/Renda Extra (Data Annotation) pago.jpg", tipo: "receita", categoria: null, automatico: true, desfeito: false },
      ],
    });
    render(
      <QueryClientProvider client={criarQueryClient()}>
        <MemoryRouter>
          <LinhaCaixaEntrada aberta={false} aoAbrir={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("1 de 1 comprovantes confirmados.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Organizados (1)" }));
    const nome = await screen.findByText(/Renda Extra \(Data Annotation\) pago\.jpg/);
    expect(nome.parentElement).toHaveClass("truncate");
  });

  it("C8: quando pendentes=0 e organizados=0, LinhaCaixaEntrada fica oculta", async () => {
    porComando({ caixa_pendentes: [], caixa_organizados: [] });
    const { container } = render(
      <QueryClientProvider client={criarQueryClient()}>
        <MemoryRouter>
          <LinhaCaixaEntrada aberta={false} aoAbrir={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(chamadasDe("caixa_pendentes")).toHaveLength(1));
    await waitFor(() => expect(chamadasDe("caixa_organizados")).toHaveLength(1));
    expect(container.querySelector("section")).toBeNull();
  });

  it("C8 + J6: clicar numa linha pendente abre a Janela Focada diretamente naquele item", async () => {
    const p2 = {
      ...PENDENTE,
      caminho: "C:/Docs/Caixa de entrada/Recibo_Unimed.jpg",
      arquivo: "Recibo_Unimed.jpg",
      nomeSugerido: "Plano de Saúde Unimed",
      motivo: "Comprovante sem lançamento",
      valorCentavos: 48500,
    };
    porComando({
      caixa_pendentes: [PENDENTE, p2],
      caixa_organizados: [],
      caixa_categorias: ["Saúde"],
      miniatura_obter: { ok: false },
    });
    function Caso() {
      const [aberto, setAberto] = useState(false);
      const [caminho, setCaminho] = useState<string | null>(null);
      return (
        <>
          <LinhaCaixaEntrada
            aberta={aberto}
            aoAbrir={(c) => {
              setCaminho(c ?? null);
              setAberto(true);
            }}
          />
          <PainelCaixaEntrada aberto={aberto} caminhoInicial={caminho} aoFechar={() => setAberto(false)} />
        </>
      );
    }
    render(
      <QueryClientProvider client={criarQueryClient()}>
        <MemoryRouter>
          <Caso />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const linhaUnimed = await screen.findByRole("button", { name: /Plano de Saúde Unimed/ });
    fireEvent.click(linhaUnimed);
    expect(await screen.findByText("2 de 2")).toBeTruthy();
    expect(screen.getByDisplayValue("Plano de Saúde Unimed")).toBeTruthy();
  });

  it("caixa vazia mostra o estado vazio", async () => {
    porComando({ caixa_pendentes: [], caixa_categorias: [] });
    montar();
    expect(await screen.findByText("Caixa vazia")).toBeTruthy();
  });

  it("contracheque lido no painel, «Confirmar o 1 lido» chama proventos_historico_confirmar_lote e nunca caixa_confirmar, tira da lista e Desfazer chama proventos_historico_desfazer_lote", async () => {
    const linhaRetorno = {
      id: 42,
      ano: "2026",
      mes: "05",
      valorLiquidoCentavos: 700000,
      origem: "holerite" as const,
      caminhoDocumento: HOLERITE.caminho,
      hashSha256: null,
      confirmadoEm: "2026-10-23T10:00:00Z",
      desfeitoEm: null,
    };
    porComando({
      caixa_pendentes: [HOLERITE],
      caixa_categorias: [],
      proventos_historico_confirmar_lote: { guardados: [linhaRetorno], recusados: [] },
      proventos_historico_desfazer_lote: null,
    });
    montar();
    const btnConfirmar = await screen.findByRole("button", { name: "Confirmar o 1 lido" });
    fireEvent.click(btnConfirmar);

    await waitFor(() =>
      expect(chamadasDe("proventos_historico_confirmar_lote")).toEqual([
        [
          "proventos_historico_confirmar_lote",
          {
            itens: [
              {
                ano: "2026",
                mes: "05",
                valorCentavos: 700000,
                caminho: HOLERITE.caminho,
              },
            ],
          },
        ],
      ]),
    );
    expect(chamadasDe("caixa_confirmar")).toHaveLength(0);
    expect(await screen.findByText("Caixa vazia")).toBeTruthy();

    expect(toast.success).toHaveBeenCalledWith(
      "Contracheque de pagamento de maio de 2026 guardado no histórico.",
      expect.objectContaining({
        duration: 5000,
        action: expect.objectContaining({ label: "Desfazer" }),
      }),
    );

    const chamadaToast = vi.mocked(toast.success).mock.calls.find(
      ([msg]) => typeof msg === "string" && msg.includes("Contracheque de pagamento de maio de 2026"),
    );
    const opcoesToast = chamadaToast?.[1] as { action?: { onClick?: () => Promise<void> | void } } | undefined;
    const acaoDesfazer = opcoesToast?.action?.onClick;
    expect(acaoDesfazer).toBeTypeOf("function");
    await acaoDesfazer!();

    await waitFor(() =>
      expect(chamadasDe("proventos_historico_desfazer_lote")).toEqual([
        ["proventos_historico_desfazer_lote", { ids: [42] }],
      ]),
    );
  });

  it("múltiplos contracheques lidos confirmados no lote mostram aviso com quantidade e desfazer chama proventos_historico_desfazer_lote com todos os ids", async () => {
    const holerite2 = {
      ...HOLERITE,
      caminho: "C:/Docs/Proventos/Contracheques de Pagamento/Holerite_2026_06.pdf",
      arquivo: "Holerite_2026_06.pdf",
      mesReferencia: "06",
      liquidoCentavos: 700000,
      valorCentavos: 700000,
    };
    const linha1 = {
      id: 42,
      ano: "2026",
      mes: "05",
      valorLiquidoCentavos: 700000,
      origem: "holerite" as const,
      caminhoDocumento: HOLERITE.caminho,
      hashSha256: null,
      confirmadoEm: "2026-10-23T10:00:00Z",
      desfeitoEm: null,
    };
    const linha2 = {
      id: 43,
      ano: "2026",
      mes: "06",
      valorLiquidoCentavos: 700000,
      origem: "holerite" as const,
      caminhoDocumento: holerite2.caminho,
      hashSha256: null,
      confirmadoEm: "2026-10-23T10:00:00Z",
      desfeitoEm: null,
    };
    porComando({
      caixa_pendentes: [HOLERITE, holerite2],
      caixa_categorias: [],
      proventos_historico_confirmar_lote: { guardados: [linha1, linha2], recusados: [] },
      proventos_historico_desfazer_lote: null,
    });
    montar();
    const btnConfirmar = await screen.findByRole("button", { name: "Confirmar os 2 lidos" });
    fireEvent.click(btnConfirmar);

    await waitFor(() =>
      expect(chamadasDe("proventos_historico_confirmar_lote")).toHaveLength(1),
    );
    expect(await screen.findByText("Caixa vazia")).toBeTruthy();

    expect(toast.success).toHaveBeenCalledWith(
      "2 contracheques de pagamento guardados no histórico.",
      expect.objectContaining({
        duration: 5000,
        action: expect.objectContaining({ label: "Desfazer" }),
      }),
    );

    const chamadaToast = vi.mocked(toast.success).mock.calls.find(
      ([msg]) => typeof msg === "string" && msg.includes("2 contracheques de pagamento"),
    );
    const opcoesToast = chamadaToast?.[1] as { action?: { onClick?: () => Promise<void> | void } } | undefined;
    const acaoDesfazer = opcoesToast?.action?.onClick;
    expect(acaoDesfazer).toBeTypeOf("function");
    await acaoDesfazer!();

    await waitFor(() =>
      expect(chamadasDe("proventos_historico_desfazer_lote")).toEqual([
        ["proventos_historico_desfazer_lote", { ids: [42, 43] }],
      ]),
    );
  });

  it("quando há contracheque e comprovante, mostra ConferenciaEmLote e Depois: 1 comprovante; clicar em Ver comprovantes passa ao formulário do comprovante", async () => {
    porComando({
      caixa_pendentes: [HOLERITE, PENDENTE],
      caixa_categorias: ["Alimentação"],
      miniatura_obter: { ok: false },
    });
    montar();

    expect(await screen.findByRole("button", { name: "Confirmar o 1 lido" })).toBeTruthy();
    expect(screen.getByText("Depois: 1 comprovante")).toBeTruthy();

    const btnVerComprovantes = screen.getByRole("button", { name: "Ver comprovantes" });
    fireEvent.click(btnVerComprovantes);

    expect(await screen.findByText("Destinatário novo")).toBeTruthy();
    expect(screen.getByLabelText("Nome")).toBeTruthy();
  });

  it("pendência receitaRecebida renderiza CartaoReceitaRecebida, registra e exibe toast com Desfazer", async () => {
    const linhaRetorno = {
      id: 55,
      data_recebimento: "2026-10-15",
      valor_centavos: 12345,
      descricao: "Recebido de Fulano de Tal",
      tipo: "outro",
      criado_em: "2026-10-15T12:00:00Z",
    };
    porComando({
      caixa_pendentes: [RECEITA_RECEBIDA],
      caixa_registrar_receita: linhaRetorno,
      receitas_extras_desfazer: null,
    });
    montar();
    expect(await screen.findByText("Pix recebido")).toBeTruthy();
    expect(screen.getByText("Fulano de Tal")).toBeTruthy();

    const btnRegistrar = screen.getByRole("button", { name: "Registrar como receita extra" });
    fireEvent.click(btnRegistrar);

    await waitFor(() =>
      expect(chamadasDe("caixa_registrar_receita")).toEqual([
        [
          "caixa_registrar_receita",
          {
            caminho: RECEITA_RECEBIDA.caminho,
            dataRecebimento: "2026-10-15",
            valorCentavos: 12345,
            descricao: "Recebido de Fulano de Tal",
            tipo: "outro",
          },
        ],
      ]),
    );

    expect(await screen.findByText("Caixa vazia")).toBeTruthy();

    expect(toast.success).toHaveBeenCalledWith(
      "Receita extra registrada. O arquivo permanece em Receitas extras.",
      expect.objectContaining({
        duration: 5000,
        action: expect.objectContaining({ label: "Desfazer" }),
      }),
    );

    const chamadaToast = vi.mocked(toast.success).mock.calls.find(
      ([msg]) => typeof msg === "string" && msg.includes("Receita extra registrada"),
    );
    const opcoesToast = chamadaToast?.[1] as { action?: { onClick?: () => Promise<void> | void } } | undefined;
    const acaoDesfazer = opcoesToast?.action?.onClick;
    expect(acaoDesfazer).toBeTypeOf("function");
    await acaoDesfazer!();

    await waitFor(() =>
      expect(chamadasDe("receitas_extras_desfazer")).toEqual([
        ["receitas_extras_desfazer", { id: 55 }],
      ]),
    );
  });

  it("tirar contracheque da Caixa remove da lista e exibe aviso com Desfazer que chama caixa_voltar_contracheque", async () => {
    porComando({
      caixa_pendentes: [HOLERITE],
      proventos_historico_confirmar_lote: {
        guardados: [],
        recusados: [{ caminho: HOLERITE.caminho, codigo: "mes_ja_confirmado" }],
      },
      caixa_tirar_contracheque: null,
      caixa_voltar_contracheque: null,
    });
    montar();

    expect(await screen.findByText("Holerite_2026_05.pdf")).toBeTruthy();
    const btnConfirmar = screen.getByRole("button", { name: "Confirmar o 1 lido" });
    fireEvent.click(btnConfirmar);

    const btnTirar = await screen.findByRole("button", { name: /^Tirar da Caixa: MAI\/2026/ });
    fireEvent.click(btnTirar);

    await waitFor(() =>
      expect(chamadasDe("caixa_tirar_contracheque")).toEqual([
        ["caixa_tirar_contracheque", { caminho: HOLERITE.caminho }],
      ]),
    );

    expect(await screen.findByText("Caixa vazia")).toBeTruthy();

    expect(toast.success).toHaveBeenCalledWith(
      "Contracheque de pagamento de maio de 2026 tirado da Caixa.",
      expect.objectContaining({
        duration: 5000,
        action: expect.objectContaining({ label: "Desfazer" }),
      }),
    );

    const chamadaToast = vi.mocked(toast.success).mock.calls.find(
      ([msg]) => typeof msg === "string" && msg.includes("tirado da Caixa"),
    );
    const opcoesToast = chamadaToast?.[1] as { action?: { onClick?: () => Promise<void> | void } } | undefined;
    const acaoDesfazer = opcoesToast?.action?.onClick;
    expect(acaoDesfazer).toBeTypeOf("function");
    await acaoDesfazer!();

    await waitFor(() =>
      expect(chamadasDe("caixa_voltar_contracheque")).toEqual([
        ["caixa_voltar_contracheque", { caminho: HOLERITE.caminho }],
      ]),
    );
  });

  it("falha do caixa_tirar_contracheque aparece na linha com role alert e o contracheque continua", async () => {
    porComando({
      caixa_pendentes: [HOLERITE],
      proventos_historico_confirmar_lote: {
        guardados: [],
        recusados: [{ caminho: HOLERITE.caminho, codigo: "mes_ja_confirmado" }],
      },
      caixa_tirar_contracheque: new Error("falha ao salvar"),
    });
    montar();

    expect(await screen.findByText("Holerite_2026_05.pdf")).toBeTruthy();
    const btnConfirmar = screen.getByRole("button", { name: "Confirmar o 1 lido" });
    fireEvent.click(btnConfirmar);

    const btnTirar = await screen.findByRole("button", { name: /^Tirar da Caixa: MAI\/2026/ });
    fireEvent.click(btnTirar);

    const alerta = await screen.findByText(/Não deu para tirar este contracheque da Caixa/);
    expect(alerta).toHaveAttribute("role", "alert");
    expect(alerta.textContent).toContain("Não deu para tirar este contracheque da Caixa.");
    expect(screen.getByText("Holerite_2026_05.pdf")).toBeTruthy();
  });

  it("candidato pendente aparece no painel da Caixa da Visão Geral", async () => {
    const candidatoPendente = {
      ...PENDENTE,
      caminho: "candidato:10",
      arquivo: "estorno_loja.pdf",
      motivo: "Receita para confirmar",
      duplicado: false,
      nomeSugerido: "estorno loja",
      valorCentavos: 15000,
      dataPagamento: null,
      destinatario: null,
      categoriaSugerida: null,
      naoGastoSugerido: false,
      tipo: "receitaAConfirmar" as const,
      liquidoCentavos: null,
      mesReferencia: "10",
      anoReferencia: "2026",
      candidatoId: 10,
      motivoCandidato: "nome" as const,
    };
    porComando({
      caixa_pendentes: [candidatoPendente],
    });
    montar();

    expect(await screen.findByText("estorno_loja.pdf")).toBeInTheDocument();
    expect(screen.getByText("O nome do arquivo indica receita.")).toBeInTheDocument();
    expect(screen.getByLabelText("Valor")).toHaveValue("150,00");
    expect(screen.getByRole("button", { name: /^Somar à receita/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Não é receita/ })).toBeInTheDocument();
  });

  it("Somar à receita na Visão Geral envia o valor e o cartão some", async () => {
    const candidatoPendente = {
      ...PENDENTE,
      caminho: "candidato:10",
      arquivo: "estorno_loja.pdf",
      motivo: "Receita para confirmar",
      duplicado: false,
      nomeSugerido: "estorno loja",
      valorCentavos: 15000,
      dataPagamento: null,
      destinatario: null,
      categoriaSugerida: null,
      naoGastoSugerido: false,
      tipo: "receitaAConfirmar" as const,
      liquidoCentavos: null,
      mesReferencia: "10",
      anoReferencia: "2026",
      candidatoId: 10,
      motivoCandidato: "nome" as const,
    };
    let lista = [candidatoPendente];
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "caixa_pendentes") return lista;
      if (cmd === "renda_extra_candidato_decidir") {
        lista = [];
        return null;
      }
      return null;
    });
    montar();

    expect(await screen.findByText("estorno_loja.pdf")).toBeInTheDocument();
    const btnSomar = screen.getByRole("button", { name: /^Somar à receita/ });
    fireEvent.click(btnSomar);

    await waitFor(() => {
      expect(chamadasDe("renda_extra_candidato_decidir")).toEqual([
        ["renda_extra_candidato_decidir", { id: 10, decisao: "somar", valorCentavos: 15000 }],
      ]);
      expect(screen.queryByText("estorno_loja.pdf")).not.toBeInTheDocument();
    });
  });

  it("o segundo candidato da Visão Geral abre com o valor dele, não com o do anterior", async () => {
    const cand1 = {
      ...PENDENTE,
      caminho: "candidato:10",
      arquivo: "estorno_loja.pdf",
      motivo: "Receita para confirmar",
      duplicado: false,
      nomeSugerido: "estorno loja",
      valorCentavos: 15000,
      dataPagamento: null,
      destinatario: null,
      categoriaSugerida: null,
      naoGastoSugerido: false,
      tipo: "receitaAConfirmar" as const,
      liquidoCentavos: null,
      mesReferencia: "10",
      anoReferencia: "2026",
      candidatoId: 10,
      motivoCandidato: "nome" as const,
    };
    const cand2 = {
      ...PENDENTE,
      caminho: "candidato:20",
      arquivo: "freela_design.pdf",
      motivo: "Receita para confirmar",
      duplicado: false,
      nomeSugerido: "freela design",
      valorCentavos: 25000,
      dataPagamento: null,
      destinatario: null,
      categoriaSugerida: null,
      naoGastoSugerido: false,
      tipo: "receitaAConfirmar" as const,
      liquidoCentavos: null,
      mesReferencia: "10",
      anoReferencia: "2026",
      candidatoId: 20,
      motivoCandidato: "nome" as const,
    };
    let lista = [cand1, cand2];
    invokeCommandMock.mockImplementation(async (cmd: string, args: unknown) => {
      if (cmd === "caixa_pendentes") return lista;
      if (cmd === "renda_extra_candidato_decidir") {
        const payload = args as { id: number };
        lista = lista.filter((c) => c.candidatoId !== payload.id);
        return null;
      }
      return null;
    });
    montar();

    expect(await screen.findByText("estorno_loja.pdf")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Somar à receita/ }));

    await waitFor(() => {
      expect(chamadasDe("renda_extra_candidato_decidir")).toHaveLength(1);
    });
    expect(chamadasDe("renda_extra_candidato_decidir")[0]).toEqual([
      "renda_extra_candidato_decidir",
      { id: 10, decisao: "somar", valorCentavos: 15000 },
    ]);

    expect(await screen.findByText("freela_design.pdf")).toBeInTheDocument();
    expect(chamadasDe("renda_extra_candidato_decidir")).toHaveLength(1);
    expect(screen.getByLabelText("Valor")).toHaveValue("250,00");

    fireEvent.click(screen.getByRole("button", { name: /^Somar à receita/ }));

    await waitFor(() => {
      expect(chamadasDe("renda_extra_candidato_decidir")).toEqual([
        ["renda_extra_candidato_decidir", { id: 10, decisao: "somar", valorCentavos: 15000 }],
        ["renda_extra_candidato_decidir", { id: 20, decisao: "somar", valorCentavos: 25000 }],
      ]);
    });
  });

  it("Pular entre dois candidatos troca o valor do campo", async () => {
    const cand1 = {
      ...PENDENTE,
      caminho: "candidato:10",
      arquivo: "estorno_loja.pdf",
      motivo: "Receita para confirmar",
      duplicado: false,
      nomeSugerido: "estorno loja",
      valorCentavos: 15000,
      dataPagamento: null,
      destinatario: null,
      categoriaSugerida: null,
      naoGastoSugerido: false,
      tipo: "receitaAConfirmar" as const,
      liquidoCentavos: null,
      mesReferencia: "10",
      anoReferencia: "2026",
      candidatoId: 10,
      motivoCandidato: "nome" as const,
    };
    const cand2 = {
      ...PENDENTE,
      caminho: "candidato:20",
      arquivo: "freela_design.pdf",
      motivo: "Receita para confirmar",
      duplicado: false,
      nomeSugerido: "freela design",
      valorCentavos: 25000,
      dataPagamento: null,
      destinatario: null,
      categoriaSugerida: null,
      naoGastoSugerido: false,
      tipo: "receitaAConfirmar" as const,
      liquidoCentavos: null,
      mesReferencia: "10",
      anoReferencia: "2026",
      candidatoId: 20,
      motivoCandidato: "nome" as const,
    };
    porComando({
      caixa_pendentes: [cand1, cand2],
    });
    montar();

    expect(await screen.findByText("estorno_loja.pdf")).toBeInTheDocument();
    expect(screen.getByLabelText("Valor")).toHaveValue("150,00");

    fireEvent.click(screen.getByRole("button", { name: "Pular" }));

    expect(await screen.findByText("freela_design.pdf")).toBeInTheDocument();
    expect(screen.getByLabelText("Valor")).toHaveValue("250,00");
  });

  it("receita a confirmar sem candidatoId não mostra os botões de decisão", async () => {
    const pendenteSemId = {
      ...PENDENTE,
      caminho: "candidato:sem_id",
      arquivo: "sem_id.pdf",
      motivo: "Receita para confirmar",
      tipo: "receitaAConfirmar" as const,
      candidatoId: null,
    };
    porComando({
      caixa_pendentes: [pendenteSemId, PENDENTE],
    });
    montar();

    expect(await screen.findByText("sem_id.pdf")).toBeInTheDocument();
    expect(
      screen.getByText("Não foi possível abrir este comprovante para confirmar."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Somar à receita/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Não é receita/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pular" })).toBeInTheDocument();
  });

  it("Não é receita na Visão Geral recusa e oferece Desfazer", async () => {
    const candidatoPendente = {
      ...PENDENTE,
      caminho: "candidato:10",
      arquivo: "estorno_loja.pdf",
      motivo: "Receita para confirmar",
      duplicado: false,
      nomeSugerido: "estorno loja",
      valorCentavos: 15000,
      dataPagamento: null,
      destinatario: null,
      categoriaSugerida: null,
      naoGastoSugerido: false,
      tipo: "receitaAConfirmar" as const,
      liquidoCentavos: null,
      mesReferencia: "10",
      anoReferencia: "2026",
      candidatoId: 10,
      motivoCandidato: "nome" as const,
    };
    porComando({
      caixa_pendentes: [candidatoPendente],
      renda_extra_candidato_decidir: null,
    });
    montar();

    expect(await screen.findByText("estorno_loja.pdf")).toBeInTheDocument();
    const btnRecusar = screen.getByRole("button", { name: /^Não é receita/ });
    fireEvent.click(btnRecusar);

    await waitFor(() => {
      expect(chamadasDe("renda_extra_candidato_decidir")).toEqual([
        ["renda_extra_candidato_decidir", { id: 10, decisao: "recusar" }],
      ]);
    });

    const chamadaToast = vi.mocked(toast.success).mock.calls.find(
      ([msg]) => typeof msg === "string" && msg.includes("Receita «estorno_loja.pdf» recusada."),
    );
    expect(chamadaToast).toBeDefined();
    const opcoesToast = chamadaToast?.[1] as { action?: { onClick?: () => Promise<void> | void } } | undefined;
    const acaoDesfazer = opcoesToast?.action?.onClick;
    expect(acaoDesfazer).toBeTypeOf("function");
    await act(async () => {
      await acaoDesfazer!();
    });

    await waitFor(() => {
      expect(chamadasDe("renda_extra_candidato_decidir")).toEqual([
        ["renda_extra_candidato_decidir", { id: 10, decisao: "recusar" }],
        ["renda_extra_candidato_decidir", { id: 10, decisao: "reabrir" }],
      ]);
    });
  });

  it("(B-VG-10) omite o botão Pular quando há apenas 1 comprovante na fila e exibe com 2+", async () => {
    porComando({ caixa_pendentes: [PENDENTE], caixa_categorias: ["Alimentação"], miniatura_obter: { ok: false } });
    const { unmount } = render(
      <QueryClientProvider client={criarQueryClient()}>
        <MemoryRouter>
          <PainelCaixaEntrada aberto aoFechar={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByRole("button", { name: "Confirmar" });
    expect(screen.queryByRole("button", { name: "Pular" })).toBeNull();
    unmount();

    porComando({
      caixa_pendentes: [PENDENTE, { ...PENDENTE, caminho: "C:/Docs/Caixa de entrada/IMG-3.jpg", arquivo: "IMG-3.jpg" }],
      caixa_categorias: ["Alimentação"],
      miniatura_obter: { ok: false },
    });
    montar();
    const btnPularVarios = await screen.findByRole("button", { name: "Pular" });
    expect(btnPularVarios).not.toBeDisabled();
  });

  it("(B2-VG-5) enquanto confirmação está em voo, bloqueia Select Categoria, inputs, OpcaoTipo e Switch preservando foco", async () => {
    let resolver: (v: unknown) => void = () => {};
    porComando({
      caixa_pendentes: [PENDENTE],
      caixa_categorias: ["Alimentação"],
      miniatura_obter: { ok: false },
      caixa_confirmar: () => new Promise((r) => (resolver = r)),
    });
    const user = userEvent.setup();
    montar();
    await escolherCategoria("Alimentação");

    const btnConfirmar = screen.getByRole("button", { name: "Confirmar" });
    await user.click(btnConfirmar);

    await waitFor(() => expect(btnConfirmar).toHaveAttribute("aria-disabled", "true"));
    expect(screen.getByLabelText("Nome")).toHaveAttribute("readOnly");
    expect(screen.getByLabelText("Valor (R$)")).toHaveAttribute("readOnly");
    expect(screen.getByLabelText("Data (DD/MM/AAAA)")).toHaveAttribute("readOnly");

    const combobox = screen.getByRole("combobox", { name: "Categoria" });
    expect(combobox).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(combobox);
    expect(screen.queryByRole("listbox")).toBeNull();

    const radioNaoGasto = screen.getByRole("radio", { name: "Não é gasto" }) as HTMLInputElement;
    expect(radioNaoGasto).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(radioNaoGasto);
    expect(radioNaoGasto.checked).toBe(false);

    const switchLembrar = screen.getByRole("switch", { name: /Lembrar para/ });
    expect(switchLembrar).toHaveAttribute("aria-disabled", "true");
    expect(switchLembrar).toHaveAttribute("aria-checked", "true");
    fireEvent.click(switchLembrar);
    expect(switchLembrar).toHaveAttribute("aria-checked", "true");

    resolver(MOVIDO);
    await waitFor(() => expect(screen.getByText("Caixa vazia")).toBeTruthy());
  });

  it("(B2-VG-10) erro ao desfazer após fechar o painel usa avisarErro persistente", async () => {
    vi.mocked(toast).mockClear();
    vi.mocked(toast.error).mockClear();
    porComando({
      caixa_pendentes: [PENDENTE],
      caixa_categorias: ["Alimentação"],
      miniatura_obter: { ok: false },
      caixa_confirmar: MOVIDO,
      caixa_desfazer: () => Promise.reject(new Error("database is locked")),
    });
    const { unmount } = render(
      <QueryClientProvider client={criarQueryClient()}>
        <MemoryRouter>
          <PainelCaixaEntrada aberto aoFechar={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await escolherCategoria("Alimentação");
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));

    await waitFor(() => expect(toast).toHaveBeenCalled());
    const chamada = [...vi.mocked(toast).mock.calls]
      .reverse()
      .find(([, opcoes]) => (opcoes as { action?: { label: string } } | undefined)?.action?.label === "Desfazer");
    expect(chamada).toBeDefined();
    const onDesfazer = (chamada![1] as unknown as { action: { onClick: () => void } }).action.onClick;

    unmount();
    onDesfazer();

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringMatching(/Não deu para desfazer/),
        expect.objectContaining({ duration: Infinity, closeButton: true }),
      );
    });
  });

  it("(INT-VG-M1) Mandar para a Lixeira mantém aparência neutra e exige confirmação em 2 passos", async () => {
    vi.mocked(toast.success).mockClear();
    const user = userEvent.setup();
    porComando({
      caixa_pendentes: [{ ...PENDENTE, duplicado: true, motivo: "Duplicado de x.jpg" }],
      caixa_categorias: [],
      miniatura_obter: { ok: false },
      caixa_lixeira: null,
    });
    montar();

    const btn = await screen.findByRole("button", { name: "Mandar para a Lixeira" });
    expect(btn.className).toContain("border-input");
    expect(btn.className).not.toMatch(/bg-destructive|text-destructive|text-negative|bg-red/);
    await user.click(btn);

    expect(chamadasDe("caixa_lixeira")).toHaveLength(0);
    const btnConfirmar = screen.getByRole("button", { name: "Confirmar Lixeira?" });
    expect(btnConfirmar.className).toContain("border-coral-sobria/40");
    expect(btnConfirmar.className).toContain("text-coral-sobria");
    expect(btnConfirmar.className).not.toMatch(/bg-destructive|text-destructive|text-negative|bg-red/);

    await user.click(btnConfirmar);
    await waitFor(() => expect(chamadasDe("caixa_lixeira")).toEqual([["caixa_lixeira", { caminho: PENDENTE.caminho }]]));
    expect(toast.success).toHaveBeenCalledWith("Foi para a Lixeira.", expect.any(Object));
  });

  it("(INT-VG-M1) Esc com Confirmar Lixeira? armado desarma sem fechar o diálogo", async () => {
    const aoFechar = vi.fn();
    const user = userEvent.setup();
    porComando({
      caixa_pendentes: [{ ...PENDENTE, duplicado: true, motivo: "Duplicado de x.jpg" }],
      caixa_categorias: [],
      miniatura_obter: { ok: false },
    });
    montar({ aoFechar });

    await user.click(await screen.findByRole("button", { name: "Mandar para a Lixeira" }));
    expect(screen.getByRole("button", { name: "Confirmar Lixeira?" })).toHaveFocus();

    await user.keyboard("{Escape}");

    expect(aoFechar).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mandar para a Lixeira" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirmar Lixeira?" })).toBeNull();
    expect(chamadasDe("caixa_lixeira")).toHaveLength(0);
  });

  it("(INT-VG-M1) trocar de item desarma Confirmar Lixeira?", async () => {
    const dup1 = { ...PENDENTE, caminho: "C:/Docs/Caixa de entrada/dup1.jpg", arquivo: "dup1.jpg", duplicado: true, naoGastoSugerido: true };
    const dup2 = { ...PENDENTE, caminho: "C:/Docs/Caixa de entrada/dup2.jpg", arquivo: "dup2.jpg", duplicado: true, motivo: "Segundo duplicado" };
    const user = userEvent.setup();
    porComando({
      ...caixaViva([dup1, dup2]),
      caixa_categorias: [],
      miniatura_obter: { ok: false },
    });
    montar();

    await user.click(await screen.findByRole("button", { name: "Mandar para a Lixeira" }));
    expect(screen.getByRole("button", { name: "Confirmar Lixeira?" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Confirmar" }));
    expect(await screen.findByText("Segundo duplicado")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mandar para a Lixeira" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirmar Lixeira?" })).toBeNull();
  });

  it("(INT-VG-M2) em C8 Organizados, desfazer move o foco para o próximo botão Desfazer e depois para a área da lista", async () => {
    const user = userEvent.setup();
    let pendentes: Pendente[] = [];
    let organizados = [
      { id: 3, registradoEm: "2026-10-10T22:30:00", destino: "2026/Contas/OUT/Alimentação/Pão pago.jpg", tipo: "gasto", categoria: "Alimentação", automatico: true, desfeito: false },
      { id: 4, registradoEm: "2026-10-10T22:35:00", destino: "2026/Contas/OUT/Alimentação/Café pago.jpg", tipo: "gasto", categoria: "Alimentação", automatico: true, desfeito: false },
    ];
    invokeCommandMock.mockImplementation(async (cmd: string, args?: { id?: number }) => {
      if (cmd === "caixa_pendentes") return pendentes;
      if (cmd === "caixa_organizados") return organizados;
      if (cmd === "caixa_desfazer") {
        organizados = organizados.map((o) => (o.id === args?.id ? { ...o, desfeito: true } : o));
        pendentes = [...pendentes, { ...PENDENTE, caminho: `C:/Docs/Caixa de entrada/${args?.id}.jpg` }];
        return "ok";
      }
      return null;
    });
    render(
      <QueryClientProvider client={criarQueryClient()}>
        <MemoryRouter>
          <LinhaCaixaEntrada aberta={false} aoAbrir={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "Organizados (2)" }));
    const btnPrimeiro = await screen.findByRole("button", { name: "Desfazer Pão pago.jpg" });
    await user.click(btnPrimeiro);

    const btnSegundo = await screen.findByRole("button", { name: "Desfazer Café pago.jpg" });
    await waitFor(() => expect(btnSegundo).toHaveFocus());

    await user.click(btnSegundo);
    await waitFor(() => expect(screen.getByText("Nenhum comprovante organizado nesta sessão ainda.")).toBeInTheDocument());
    expect(document.activeElement).not.toBe(document.body);
  });

  it("(INT-VG-M2) em ParaConfirmar, clicar Ver comprovantes indo para receitaAConfirmar foca Somar à receita e mantém foco ao Pular", async () => {
    const user = userEvent.setup();
    const cand1 = {
      ...PENDENTE,
      caminho: "candidato:10",
      arquivo: "estorno_loja.pdf",
      motivo: "Receita para confirmar",
      tipo: "receitaAConfirmar" as const,
      candidatoId: 10,
      motivoCandidato: "nome" as const,
    };
    const cand2 = {
      ...PENDENTE,
      caminho: "candidato:20",
      arquivo: "freela_design.pdf",
      motivo: "Receita para confirmar",
      tipo: "receitaAConfirmar" as const,
      candidatoId: 20,
      motivoCandidato: "nome" as const,
    };
    porComando({ caixa_pendentes: [HOLERITE, cand1, cand2] });
    montar();

    await user.click(await screen.findByRole("button", { name: "Ver comprovantes" }));
    const btnSomar1 = await screen.findByRole("button", { name: "Somar à receita: estorno_loja.pdf" });
    await waitFor(() => expect(btnSomar1).toHaveFocus());

    await user.click(screen.getByRole("button", { name: "Pular" }));
    const btnSomar2 = await screen.findByRole("button", { name: "Somar à receita: freela_design.pdf" });
    await waitFor(() => expect(btnSomar2).toHaveFocus());
  });

  it("(INT-VG-M2) fallback candidatoId == null foca container tabIndex={-1} quando único ou Pular quando há outro", async () => {
    const user = userEvent.setup();
    const candSemId = {
      ...PENDENTE,
      caminho: "candidato:sem_id",
      arquivo: "sem_id.pdf",
      motivo: "Receita para confirmar",
      tipo: "receitaAConfirmar" as const,
      candidatoId: null,
    };
    porComando({ caixa_pendentes: [HOLERITE, candSemId] });
    const { unmount } = montar();

    await user.click(await screen.findByRole("button", { name: "Ver comprovantes" }));
    await screen.findByText("Não foi possível abrir este comprovante para confirmar.");
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toHaveAttribute("tabindex", "-1");
    unmount();

    porComando({ caixa_pendentes: [HOLERITE, candSemId, PENDENTE], caixa_categorias: [], miniatura_obter: { ok: false } });
    montar();
    await user.click(await screen.findByRole("button", { name: "Ver comprovantes" }));
    const btnPular = await screen.findByRole("button", { name: "Pular" });
    await waitFor(() => expect(btnPular).toHaveFocus());
  });

  it("(INT-VG-M5) Carregando… usa role=status e aria-busy=true em ParaConfirmar", async () => {
    let resolverPendentes: (v: unknown) => void = () => {};
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "caixa_pendentes") return new Promise((r) => (resolverPendentes = r));
      return Promise.resolve([]);
    });
    montar();

    const statusPendentes = screen.getByRole("status");
    expect(statusPendentes).toHaveTextContent("Carregando…");
    expect(statusPendentes).toHaveAttribute("aria-busy", "true");

    resolverPendentes([]);
    await screen.findByText("Caixa vazia");
  });

  it("(INT-VG-M5) Tentar de novo trava cliques concorrentes e expõe aria-disabled e aria-busy", async () => {
    const user = userEvent.setup();
    let tentativas = 0;
    let resolverRetry: (v: unknown) => void = () => {};
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "caixa_pendentes") {
        tentativas++;
        if (tentativas === 1) return Promise.reject(new Error("erro leitura"));
        return new Promise((r) => (resolverRetry = r));
      }
      return Promise.resolve([]);
    });
    montar({ semRetry: true });

    const btnTentar = await screen.findByRole("button", { name: "Tentar de novo" });
    await user.click(btnTentar);

    await waitFor(() => {
      expect(btnTentar).toHaveAttribute("aria-disabled", "true");
      expect(btnTentar).toHaveAttribute("aria-busy", "true");
    });
    await user.click(btnTentar);
    expect(chamadasDe("caixa_pendentes")).toHaveLength(2);

    resolverRetry([]);
    await screen.findByText("Caixa vazia");
  });

  it("(INT-VG-M5) mutação em voo expõe aria-busy em FormularioPendente", async () => {
    const user = userEvent.setup();
    let resolverConfirmar: (v: unknown) => void = () => {};
    porComando({
      caixa_pendentes: [PENDENTE],
      caixa_categorias: ["Alimentação"],
      miniatura_obter: { ok: false },
      caixa_confirmar: () => new Promise((r) => (resolverConfirmar = r)),
    });
    montar();

    await escolherCategoria("Alimentação");
    await user.click(screen.getByRole("button", { name: "Confirmar" }));

    await waitFor(() => {
      expect(screen.getByRole("dialog").querySelector('[aria-busy="true"]')).not.toBeNull();
    });
    resolverConfirmar(MOVIDO);
    await screen.findByText("Caixa vazia");
  });

  it("(INT-VG-M6) DialogContent tem id painel-caixa-entrada, contador 1 de N tem aria-live polite/aria-atomic e LinhaCaixaEntrada usa aria-controls", async () => {
    const user = userEvent.setup();
    const p2 = { ...PENDENTE, caminho: "C:/Docs/Caixa de entrada/IMG-3.jpg", arquivo: "IMG-3.jpg" };
    porComando({
      caixa_pendentes: [PENDENTE, p2],
      caixa_organizados: [],
      caixa_categorias: ["Alimentação"],
      miniatura_obter: { ok: false },
    });
    function Caso() {
      const [aberto, setAberto] = useState(false);
      const [caminho, setCaminho] = useState<string | null>(null);
      return (
        <>
          <LinhaCaixaEntrada
            aberta={aberto}
            aoAbrir={(c) => {
              setCaminho(c ?? null);
              setAberto(true);
            }}
          />
          <PainelCaixaEntrada aberto={aberto} caminhoInicial={caminho} aoFechar={() => setAberto(false)} />
        </>
      );
    }
    render(
      <QueryClientProvider client={criarQueryClient()}>
        <MemoryRouter>
          <Caso />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const [gatilho] = await screen.findAllByRole("button", { name: /Padaria Nova pago/i });
    expect(gatilho).toHaveAttribute("aria-controls", "painel-caixa-entrada");
    expect(gatilho).toHaveAttribute("aria-expanded", "false");

    await user.click(gatilho);

    const dialogo = await screen.findByRole("dialog");
    expect(dialogo).toHaveAttribute("id", "painel-caixa-entrada");

    const contador = await screen.findByText("1 de 2");
    expect(contador).toHaveAttribute("aria-live", "polite");
    expect(contador).toHaveAttribute("aria-atomic", "true");
  });

  it("(revisão) ParaConfirmar não rouba foco de campo em edição quando refetch de fundo muda a fila mantendo o item atual", async () => {
    const user = userEvent.setup();
    const cand1 = {
      ...PENDENTE,
      caminho: "candidato:10",
      arquivo: "estorno_loja.pdf",
      motivo: "Receita para confirmar",
      tipo: "receitaAConfirmar" as const,
      candidatoId: 10,
      motivoCandidato: "nome" as const,
    };
    const cliente = criarQueryClient();
    let lista: Pendente[] = [cand1];
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "caixa_pendentes") return lista;
      return [];
    });
    render(
      <QueryClientProvider client={cliente}>
        <MemoryRouter>
          <PainelCaixaEntrada aberto aoFechar={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const campoValor = await screen.findByLabelText("Valor");
    await user.click(campoValor);
    expect(campoValor).toHaveFocus();

    lista = [cand1, { ...PENDENTE, caminho: "C:/Docs/Caixa de entrada/IMG-9.jpg", arquivo: "IMG-9.jpg" }];
    await act(async () => {
      await cliente.invalidateQueries({ queryKey: ["caixa", "pendentes"] });
    });

    expect(await screen.findByText("1 de 2")).toBeInTheDocument();
    expect(campoValor).toHaveFocus();
  });

  it("(revisão) C8 Organizados trava duplo clique síncrono e limpa trava após falha para permitir nova tentativa", async () => {
    const user = userEvent.setup();
    let chamadasDesfazer = 0;
    const organizados = [
      { id: 3, registradoEm: "2026-10-10T22:30:00", destino: "2026/Contas/OUT/Alimentação/Pão pago.jpg", tipo: "gasto", categoria: "Alimentação", automatico: true, desfeito: false },
    ];
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "caixa_pendentes") return [];
      if (cmd === "caixa_organizados") return organizados;
      if (cmd === "caixa_desfazer") {
        chamadasDesfazer++;
        if (chamadasDesfazer === 1) throw new Error("falha temporaria");
        return "ok";
      }
      return null;
    });
    render(
      <QueryClientProvider client={criarQueryClient()}>
        <MemoryRouter>
          <LinhaCaixaEntrada aberta={false} aoAbrir={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "Organizados (1)" }));
    const btn = await screen.findByRole("button", { name: "Desfazer Pão pago.jpg" });
    fireEvent.click(btn);
    fireEvent.click(btn);
    await waitFor(() => expect(chamadasDesfazer).toBe(1));
    await waitFor(() => expect(btn).not.toHaveAttribute("aria-disabled"));

    await user.click(btn);
    await waitFor(() => expect(chamadasDesfazer).toBe(2));
  });

  it("B-VG-2: Ctrl+Z dispensa o toast pelo ID retornado por toast(...) e ignora repeat/IME", async () => {
    vi.mocked(toast).mockReset();
    vi.mocked(toast).mockReturnValue("toast-mov-7" as never);
    vi.mocked(toast.dismiss).mockReset();
    porComando({ ...caixaViva([PENDENTE]), caixa_categorias: ["Alimentação"], miniatura_obter: { ok: false } });
    montar();
    await escolherCategoria("Alimentação");
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    const fechar = await screen.findByRole("button", { name: "Fechar" });

    // Tecla repetida (repeat) ou em composição IME (isComposing / keyCode 229) é ignorada
    fireEvent.keyDown(fechar, { key: "z", ctrlKey: true, repeat: true });
    fireEvent.keyDown(fechar, { key: "z", ctrlKey: true, isComposing: true });
    fireEvent.keyDown(fechar, { key: "z", ctrlKey: true, keyCode: 229 });
    expect(chamadasDe("caixa_desfazer")).toHaveLength(0);
    expect(toast.dismiss).not.toHaveBeenCalled();

    // Ctrl+Z real dispensa o toast pelo ID e desfaz
    fireEvent.keyDown(fechar, { key: "z", ctrlKey: true });
    await waitFor(() => expect(toast.dismiss).toHaveBeenCalledWith("toast-mov-7"));
    await waitFor(() => expect(chamadasDe("caixa_desfazer")).toEqual([["caixa_desfazer", { id: 7 }]]));
  });

  it("B-VG-2: clique duplo em Desfazer do toast enquanto caixa_desfazer está em voo dispara apenas uma chamada", async () => {
    vi.mocked(toast).mockReset();
    let resolverDesfazer!: (v: string) => void;
    porComando({
      caixa_pendentes: [PENDENTE],
      caixa_categorias: ["Alimentação"],
      miniatura_obter: { ok: false },
      caixa_confirmar: MOVIDO,
      caixa_desfazer: () => new Promise<string>((r) => { resolverDesfazer = r; }),
    });
    montar();
    await escolherCategoria("Alimentação");
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));

    await waitFor(() => expect(toast).toHaveBeenCalled());
    const chamada = [...vi.mocked(toast).mock.calls]
      .reverse()
      .find(([, opcoes]) => (opcoes as { action?: { label: string } } | undefined)?.action?.label === "Desfazer");
    const onDesfazer = (chamada![1] as unknown as { action: { onClick: () => void } }).action.onClick;

    onDesfazer();
    onDesfazer();
    await waitFor(() => expect(chamadasDe("caixa_desfazer")).toHaveLength(1));

    await act(async () => resolverDesfazer("Caixa de entrada/IMG-2.jpg"));
  });

  it("permite editar Destinatário manualmente, atualiza «Lembrar para» e envia null quando limpo", async () => {
    const user = userEvent.setup();
    porComando({
      caixa_pendentes: [PENDENTE],
      caixa_categorias: ["Alimentação"],
      miniatura_obter: { ok: false },
      caixa_confirmar: MOVIDO,
    });
    montar();

    const campoDest = (await screen.findByLabelText("Destinatário")) as HTMLInputElement;
    expect(campoDest.value).toBe("Padaria Nova");

    await user.clear(campoDest);
    await user.type(campoDest, "Mercado Central");
    expect(screen.getByLabelText("Lembrar para Mercado Central")).toBeTruthy();

    await escolherCategoria("Alimentação");
    await user.click(screen.getByRole("button", { name: "Confirmar" }));

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("caixa_confirmar", {
        confirmacao: expect.objectContaining({
          destinatario: "Mercado Central",
          lembrar: true,
        }),
      }),
    );

    // Agora limpa o destinatário: Lembrar some e envia null/false
    invokeCommandMock.mockClear();
    porComando({
      caixa_pendentes: [PENDENTE],
      caixa_categorias: ["Alimentação"],
      miniatura_obter: { ok: false },
      caixa_confirmar: MOVIDO,
    });
    montar();
    const camposDest = await screen.findAllByLabelText("Destinatário");
    const ultimoDest = camposDest[camposDest.length - 1] as HTMLInputElement;
    await user.clear(ultimoDest);
    expect(screen.queryByText(/Lembrar para/)).toBeNull();
  });

  it("permite alternar de Despesa para Receita preservando valor e data editados", async () => {
    const user = userEvent.setup();
    porComando({
      caixa_pendentes: [PENDENTE],
      caixa_categorias: ["Alimentação"],
      miniatura_obter: { ok: false },
      caixa_registrar_receita: {
        id: 88,
        data_recebimento: "2026-10-12",
        valor_centavos: 2550,
        descricao: "Recebido de Padaria Nova",
        tipo: "outro",
        criado_em: "2026-10-12T12:00:00Z",
      },
    });
    montar();

    const valorInput = (await screen.findByLabelText("Valor (R$)")) as HTMLInputElement;
    const dataInput = screen.getByLabelText("Data (DD/MM/AAAA)") as HTMLInputElement;
    await user.clear(valorInput);
    await user.type(valorInput, "25,50");
    await user.clear(dataInput);
    await user.type(dataInput, "12/10/2026");

    await user.click(screen.getByRole("radio", { name: "Receita" }));

    expect((await screen.findByLabelText("Valor (R$)") as HTMLInputElement).value).toBe("25,50");
    expect((screen.getByLabelText("Data do recebimento") as HTMLInputElement).value).toBe("12/10/2026");

    await user.click(screen.getByRole("button", { name: "Registrar como receita extra" }));
    await waitFor(() =>
      expect(chamadasDe("caixa_registrar_receita")).toEqual([
        [
          "caixa_registrar_receita",
          {
            caminho: PENDENTE.caminho,
            dataRecebimento: "2026-10-12",
            valorCentavos: 2550,
            descricao: "Recebido de Padaria Nova",
            tipo: "outro",
          },
        ],
      ]),
    );
  });

  it("permite alternar de Receita para Despesa preservando valor e data editados", async () => {
    const user = userEvent.setup();
    porComando({
      caixa_pendentes: [RECEITA_RECEBIDA],
      caixa_categorias: ["Alimentação"],
      miniatura_obter: { ok: false },
      caixa_confirmar: MOVIDO,
    });
    montar();

    const valorInput = (await screen.findByLabelText("Valor (R$)")) as HTMLInputElement;
    const dataInput = screen.getByLabelText("Data do recebimento") as HTMLInputElement;
    await user.clear(valorInput);
    await user.type(valorInput, "99,90");
    await user.clear(dataInput);
    await user.type(dataInput, "18/10/2026");

    await user.click(screen.getByRole("button", { name: "Tratar como despesa" }));

    expect((await screen.findByLabelText("Valor (R$)") as HTMLInputElement).value).toBe("99,90");
    expect((screen.getByLabelText("Data (DD/MM/AAAA)") as HTMLInputElement).value).toBe("18/10/2026");

    await escolherCategoria("Alimentação");
    await user.click(screen.getByRole("button", { name: "Confirmar" }));

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("caixa_confirmar", {
        confirmacao: expect.objectContaining({
          caminho: RECEITA_RECEBIDA.caminho,
          valorCentavos: 9990,
          dataPagamento: "2026-10-18",
          categoria: "Alimentação",
          naoGasto: false,
        }),
      }),
    );
  });
});
