import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Pendente } from "@/hooks/useCaixaEntrada";
import { criarQueryClient } from "@/lib/queryClient";
import type { ResultadoLoteHolerite } from "@/types/proventos";
import { ConferenciaEmLote } from "./ConferenciaEmLote";

const invokeCommandMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

const LIDO_1: Pendente = {
  caminho: "C:/Docs/Holerite_2026_01.pdf",
  arquivo: "Holerite_2026_01.pdf",
  motivo: "Contracheque de pagamento",
  duplicado: false,
  nomeSugerido: "Holerite 2026-01",
  valorCentavos: 500000,
  dataPagamento: null,
  destinatario: null,
  categoriaSugerida: null,
  naoGastoSugerido: false,
  tipo: "holeriteMensal",
  liquidoCentavos: 500000,
  mesReferencia: "01",
  anoReferencia: "2026",
  decomposicao: {
    brutoCentavos: 800000,
    descontosCentavos: 300000,
    saudeCentavos: 50000,
    emprestimoCentavos: 0,
    previdenciaCentavos: 100000,
    impostoCentavos: 150000,
    rubricas: [],
  },
};

const LIDO_2: Pendente = {
  caminho: "C:/Docs/Holerite_2026_02.pdf",
  arquivo: "Holerite_2026_02.pdf",
  motivo: "Contracheque de pagamento",
  duplicado: false,
  nomeSugerido: "Holerite 2026-02",
  valorCentavos: 520000,
  dataPagamento: null,
  destinatario: null,
  categoriaSugerida: null,
  naoGastoSugerido: false,
  tipo: "holeriteMensal",
  liquidoCentavos: 520000,
  mesReferencia: "02",
  anoReferencia: "2026",
};

const NAO_LIDO: Pendente = {
  caminho: "C:/Docs/Holerite_Sem_Leitura.pdf",
  arquivo: "Holerite_Sem_Leitura.pdf",
  motivo: "Contracheque de pagamento",
  duplicado: false,
  nomeSugerido: "Holerite Não Lido",
  valorCentavos: null,
  dataPagamento: null,
  destinatario: null,
  categoriaSugerida: null,
  naoGastoSugerido: false,
  tipo: "holeriteMensal",
  liquidoCentavos: null,
  mesReferencia: null,
  anoReferencia: null,
};

function montar({
  contracheques = [],
  aoGuardados = vi.fn(),
  aoTirarDaCaixa = vi.fn().mockResolvedValue(undefined),
}: {
  contracheques?: Pendente[];
  aoGuardados?: (res: ResultadoLoteHolerite) => void;
  aoTirarDaCaixa?: (p: Pendente) => Promise<void>;
} = {}) {
  const queryClient = criarQueryClient();
  const renderizar = (lista: Pendente[]) => (
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <ConferenciaEmLote
          contracheques={lista}
          aoGuardados={aoGuardados}
          aoTirarDaCaixa={aoTirarDaCaixa}
        />
      </QueryClientProvider>
    </MemoryRouter>
  );
  const res = render(renderizar(contracheques));
  return {
    ...res,
    aoGuardados,
    aoTirarDaCaixa,
    atualizarContracheques: (lista: Pendente[]) => res.rerender(renderizar(lista)),
  };
}

describe("ConferenciaEmLote", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("mostra «Confirmar os 2 lidos» com 2 lidos e 1 não lido", () => {
    montar({ contracheques: [LIDO_1, LIDO_2, NAO_LIDO] });
    expect(screen.getByRole("button", { name: "Confirmar os 2 lidos" })).toBeTruthy();
  });

  it("o clique manda só os 2 lidos num único proventos_historico_confirmar_lote", async () => {
    invokeCommandMock.mockResolvedValueOnce({ guardados: [], recusados: [] });
    const { aoGuardados } = montar({ contracheques: [LIDO_1, LIDO_2, NAO_LIDO] });

    fireEvent.click(screen.getByRole("button", { name: "Confirmar os 2 lidos" }));

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    });
    expect(invokeCommandMock).toHaveBeenCalledWith("proventos_historico_confirmar_lote", {
      itens: [
        {
          ano: "2026",
          mes: "01",
          valorCentavos: 500000,
          caminho: LIDO_1.caminho,
        },
        {
          ano: "2026",
          mes: "02",
          valorCentavos: 520000,
          caminho: LIDO_2.caminho,
        },
      ],
    });
    await waitFor(() => {
      expect(aoGuardados).toHaveBeenCalled();
    });
  });

  it("Enter duplo manda uma vez só", async () => {
    let resolver: (val: unknown) => void = () => {};
    invokeCommandMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolver = resolve;
        }),
    );
    montar({ contracheques: [LIDO_1] });

    const botao = screen.getByRole("button", { name: "Confirmar o 1 lido" });
    fireEvent.click(botao);
    fireEvent.click(botao);

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    });
    resolver({ guardados: [], recusados: [] });
  });

  it("linha não lida sem valor recusa com aviso e foco no campo", async () => {
    montar({ contracheques: [NAO_LIDO] });

    const botaoGuardar = screen.getByRole("button", { name: /^Guardar/ });
    fireEvent.click(botaoGuardar);

    expect(await screen.findByText(/Informe um valor líquido maior que zero/i)).toBeTruthy();
    const campoValor = screen.getByLabelText(/^Líquido \(R\$\)/);
    expect(campoValor).toHaveFocus();
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });

  it("com valor e mês manda só ela", async () => {
    invokeCommandMock.mockResolvedValueOnce({ guardados: [], recusados: [] });
    const user = userEvent.setup();
    const { aoGuardados } = montar({ contracheques: [NAO_LIDO] });

    const campoValor = screen.getByLabelText(/^Líquido \(R\$\)/);
    const campoMes = screen.getByLabelText(/^Mês/);

    await user.type(campoValor, "4.500,00");
    await user.type(campoMes, "03/2026");

    const botaoGuardar = screen.getByRole("button", { name: /^Guardar/ });
    await user.click(botaoGuardar);

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("proventos_historico_confirmar_lote", {
        itens: [
          {
            ano: "2026",
            mes: "03",
            valorCentavos: 450000,
            caminho: NAO_LIDO.caminho,
          },
        ],
      });
    });
    expect(aoGuardados).toHaveBeenCalled();
  });

  it("recusa de mês já confirmado exibe aviso específico e botão Tirar da Caixa", async () => {
    invokeCommandMock.mockResolvedValueOnce({
      guardados: [],
      recusados: [
        {
          caminho: LIDO_1.caminho,
          codigo: "mes_ja_confirmado",
        },
      ],
    });
    montar({ contracheques: [LIDO_1] });

    fireEvent.click(screen.getByRole("button", { name: "Confirmar o 1 lido" }));

    expect(
      await screen.findByText(
        "Já há contracheque guardado para este mês. Tire este da Caixa.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Tirar da Caixa/ })).toBeTruthy();
  });

  it("recusa com outro código não mostra o botão Tirar da Caixa", async () => {
    invokeCommandMock.mockResolvedValueOnce({
      guardados: [],
      recusados: [
        {
          caminho: LIDO_1.caminho,
          codigo: "outro_erro",
        },
      ],
    });
    montar({ contracheques: [LIDO_1] });

    fireEvent.click(screen.getByRole("button", { name: "Confirmar o 1 lido" }));

    expect(await screen.findByText("Não deu para guardar este contracheque.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Tirar da Caixa/ })).toBeNull();
  });

  it("clique em Tirar da Caixa chama aoTirarDaCaixa e duplo clique chama uma vez só", async () => {
    const user = userEvent.setup();
    let resolver: () => void = () => {};
    const promessa = new Promise<void>((resolve) => {
      resolver = resolve;
    });
    const aoTirarDaCaixa = vi.fn().mockImplementation(() => promessa);

    invokeCommandMock.mockResolvedValueOnce({
      guardados: [],
      recusados: [{ caminho: LIDO_1.caminho, codigo: "mes_ja_confirmado" }],
    });
    montar({ contracheques: [LIDO_1], aoTirarDaCaixa });

    await user.click(screen.getByRole("button", { name: "Confirmar o 1 lido" }));
    const botaoTirar = await screen.findByRole("button", { name: /^Tirar da Caixa/ });

    await user.click(botaoTirar);
    await user.click(botaoTirar);

    expect(aoTirarDaCaixa).toHaveBeenCalledTimes(1);
    expect(aoTirarDaCaixa).toHaveBeenCalledWith(LIDO_1);
    resolver();
  });

  it("Enter no botão Tirar da Caixa tira o contracheque e não abre o detalhe da linha", async () => {
    const user = userEvent.setup();
    const aoTirarDaCaixa = vi.fn().mockResolvedValue(undefined);

    invokeCommandMock.mockResolvedValueOnce({
      guardados: [],
      recusados: [{ caminho: LIDO_1.caminho, codigo: "mes_ja_confirmado" }],
    });
    montar({ contracheques: [LIDO_1], aoTirarDaCaixa });

    await user.click(screen.getByRole("button", { name: "Confirmar o 1 lido" }));
    const botaoTirar = await screen.findByRole("button", { name: /^Tirar da Caixa/ });

    botaoTirar.focus();
    await user.keyboard("{Enter}");

    expect(aoTirarDaCaixa).toHaveBeenCalledTimes(1);
    expect(aoTirarDaCaixa).toHaveBeenCalledWith(LIDO_1);
  });

  it("depois de tirar, a linha perde o aviso e o botão, e o foco vai para a lista", async () => {
    const user = userEvent.setup();
    invokeCommandMock.mockResolvedValueOnce({
      guardados: [],
      recusados: [
        { caminho: LIDO_1.caminho, codigo: "mes_ja_confirmado" },
        { caminho: LIDO_2.caminho, codigo: "mes_ja_confirmado" },
      ],
    });
    montar({ contracheques: [LIDO_1, LIDO_2] });

    await user.click(screen.getByRole("button", { name: "Confirmar os 2 lidos" }));
    const botoes = await screen.findAllByRole("button", { name: /^Tirar da Caixa/ });
    expect(botoes).toHaveLength(2);

    await user.click(botoes[0]);

    expect(await screen.findAllByRole("button", { name: /^Tirar da Caixa/ })).toHaveLength(1);
    expect(screen.getByRole("list")).toHaveFocus();
  });

  it("falha ao tirar da caixa aparece na linha com role alert", async () => {
    const user = userEvent.setup();
    const aoTirarDaCaixa = vi.fn().mockRejectedValueOnce(new Error("permissão negada"));

    invokeCommandMock.mockResolvedValueOnce({
      guardados: [],
      recusados: [{ caminho: LIDO_1.caminho, codigo: "mes_ja_confirmado" }],
    });
    montar({ contracheques: [LIDO_1], aoTirarDaCaixa });

    await user.click(screen.getByRole("button", { name: "Confirmar o 1 lido" }));
    const botaoTirar = await screen.findByRole("button", { name: /^Tirar da Caixa/ });
    await user.click(botaoTirar);

    const alert = await screen.findByText(/Não deu para tirar este contracheque da Caixa/);
    expect(alert).toHaveAttribute("role", "alert");
    expect(alert.textContent).toContain("Permissão negada");
    expect(screen.getByText("Holerite_2026_01.pdf")).toBeTruthy();
  });

  it("sem contracheque lido o botão do lote não aparece", () => {
    montar({ contracheques: [NAO_LIDO] });
    expect(screen.queryByRole("button", { name: /Confirmar/i })).toBeNull();
  });

  // decisão D-VG-9 de 03/11: o título da linha lida é o controle do detalhe, com papel e estado de aberto.
  it("o título do contracheque lido é um botão com aria-expanded que abre o detalhe pelo Enter", async () => {
    const user = userEvent.setup();
    montar({ contracheques: [LIDO_1] });
    const controle = screen.getByRole("button", { name: /Contracheque · JAN\/2026/, expanded: false });
    controle.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: /Contracheque · JAN\/2026/, expanded: true })).toHaveFocus();
    expect(screen.getByRole("group", { name: "Do bruto ao líquido" })).toBeTruthy();
    await user.keyboard(" ");
    expect(screen.getByRole("button", { name: /Contracheque · JAN\/2026/, expanded: false })).toHaveFocus();
    expect(screen.getAllByRole("listitem")[0]).not.toHaveAttribute("tabindex");
  });

  it("o detalhe «Do bruto ao líquido» abre ao clicar numa linha lida", () => {
    montar({ contracheques: [LIDO_1] });

    expect(screen.queryByRole("group", { name: "Do bruto ao líquido" })).toBeNull();

    const linhaLida = screen.getByText("Contracheque · JAN/2026");
    fireEvent.click(linhaLida);

    expect(screen.getByRole("group", { name: "Do bruto ao líquido" })).toBeTruthy();
    expect(screen.getByText("R$ 8.000,00")).toBeTruthy();
    expect(screen.getByText("R$ 3.000,00")).toBeTruthy();
  });

  it("falha do banco no lote aparece na tela e o botão volta a funcionar", async () => {
    invokeCommandMock.mockRejectedValueOnce("banco indisponível");
    const { aoGuardados } = montar({ contracheques: [LIDO_1, LIDO_2] });

    fireEvent.click(screen.getByRole("button", { name: "Confirmar os 2 lidos" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/Não deu para guardar os contracheques/);
    expect(aoGuardados).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Confirmar os 2 lidos" })).not.toHaveAttribute("aria-disabled", "true");
  });

  it("contracheque recusado sai do lote: o próximo clique não o reenvia e nada guardado avisa acima do botão", async () => {
    invokeCommandMock.mockResolvedValueOnce({
      guardados: [],
      recusados: [{ caminho: LIDO_1.caminho, codigo: "mes_ja_confirmado" }],
    });
    montar({ contracheques: [LIDO_1, LIDO_2] });

    fireEvent.click(screen.getByRole("button", { name: "Confirmar os 2 lidos" }));

    expect(await screen.findByText("Nenhum contracheque foi guardado. Veja o motivo em cada linha.")).toBeTruthy();
    invokeCommandMock.mockResolvedValueOnce({ guardados: [], recusados: [] });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar o 1 lido" }));
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledTimes(2));
    expect(invokeCommandMock.mock.calls[1][1]).toEqual({
      itens: [{ ano: "2026", mes: "02", valorCentavos: 520000, caminho: LIDO_2.caminho }],
    });
  });

  it("falha do banco ao guardar uma linha aparece nessa linha", async () => {
    invokeCommandMock.mockRejectedValueOnce("banco indisponível");
    const user = userEvent.setup();
    const { aoGuardados } = montar({ contracheques: [NAO_LIDO] });

    await user.type(screen.getByLabelText(/^Líquido \(R\$\)/), "4500,00");
    await user.type(screen.getByLabelText(/^Mês/), "03/2026{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent(/Não deu para guardar este contracheque/);
    expect(aoGuardados).not.toHaveBeenCalled();
  });

  it("permite corrigir valor e mês de contracheque lido antes de confirmar o lote", async () => {
    invokeCommandMock.mockResolvedValueOnce({ guardados: [], recusados: [] });
    const user = userEvent.setup();
    montar({ contracheques: [LIDO_1] });

    await user.click(screen.getByRole("button", { name: "Corrigir valores de JAN/2026" }));

    const campoValor = screen.getByLabelText("Líquido (R$)");
    const campoMes = screen.getByLabelText("Mês");
    expect(campoValor).toHaveValue("5.000,00");
    expect(campoMes).toHaveValue("01/2026");

    await user.clear(campoValor);
    await user.type(campoValor, "6.123,45");
    await user.clear(campoMes);
    await user.type(campoMes, "11/2026");
    await user.click(screen.getByRole("button", { name: "Aplicar" }));

    expect(screen.getByText("ajustado")).toBeTruthy();
    expect(screen.getByText("Contracheque · NOV/2026")).toBeTruthy();
    expect(screen.getByText("R$ 6.123,45")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Confirmar o 1 lido" }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("proventos_historico_confirmar_lote", {
        itens: [{ ano: "2026", mes: "11", valorCentavos: 612345, caminho: LIDO_1.caminho }],
      }),
    );
  });

  it("oculta o detalhe «Do bruto ao líquido» quando o valor líquido é corrigido", async () => {
    const user = userEvent.setup();
    montar({ contracheques: [LIDO_1] });

    await user.click(screen.getByRole("button", { name: "Corrigir valores de JAN/2026" }));
    const campoValor = screen.getByLabelText("Líquido (R$)");
    await user.clear(campoValor);
    await user.type(campoValor, "6.123,45");
    await user.click(screen.getByRole("button", { name: "Aplicar" }));

    expect(screen.queryByRole("button", { name: /Contracheque · JAN\/2026/ })).toBeNull();
    fireEvent.click(screen.getByText("Contracheque · JAN/2026"));
    expect(screen.queryByRole("group", { name: "Do bruto ao líquido" })).toBeNull();
  });

  it("valida edição inline com aria-invalid, aria-describedby e foco sem esconder o botão de lote", async () => {
    const user = userEvent.setup();
    montar({ contracheques: [LIDO_1] });

    await user.click(screen.getByRole("button", { name: "Corrigir valores de JAN/2026" }));

    const campoValor = screen.getByLabelText("Líquido (R$)");
    const campoMes = screen.getByLabelText("Mês");
    expect(campoValor).toHaveAttribute("aria-invalid", "false");
    expect(campoValor).not.toHaveAttribute("aria-describedby");
    expect(campoMes).toHaveAttribute("aria-invalid", "false");
    expect(campoMes).not.toHaveAttribute("aria-describedby");

    await user.clear(campoValor);
    await user.type(campoValor, "0");
    await user.click(screen.getByRole("button", { name: "Aplicar" }));

    const alertaValor = screen.getByRole("alert");
    expect(alertaValor).toHaveAttribute("id");
    expect(campoValor).toHaveAttribute("aria-invalid", "true");
    expect(campoValor).toHaveAttribute("aria-describedby", alertaValor.getAttribute("id"));
    expect(campoValor).toHaveFocus();
    expect(screen.getByRole("button", { name: "Confirmar o 1 lido" })).toBeTruthy();

    await user.clear(campoValor);
    await user.type(campoValor, "6.123,45");
    await user.clear(campoMes);
    await user.type(campoMes, "13/2026");
    await user.click(screen.getByRole("button", { name: "Aplicar" }));

    const alertaMes = screen.getByRole("alert");
    expect(campoMes).toHaveAttribute("aria-invalid", "true");
    expect(campoMes).toHaveAttribute("aria-describedby", alertaMes.getAttribute("id"));
    expect(campoMes).toHaveFocus();
  });

  it("Escape na edição inline fecha sem salvar, trava propagação e devolve o foco ao lápis", async () => {
    const user = userEvent.setup();
    montar({ contracheques: [LIDO_1] });

    const botaoEditar = screen.getByRole("button", { name: "Corrigir valores de JAN/2026" });
    await user.click(botaoEditar);

    const campoValor = screen.getByLabelText("Líquido (R$)");
    await user.clear(campoValor);
    await user.type(campoValor, "9.999,99");

    const spyDocumento = vi.fn();
    document.addEventListener("keydown", spyDocumento);
    try {
      await user.keyboard("{Escape}");
    } finally {
      document.removeEventListener("keydown", spyDocumento);
    }

    expect(spyDocumento).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Líquido (R$)")).toBeNull();
    expect(screen.queryByText("ajustado")).toBeNull();
    expect(screen.getByText("R$ 5.000,00")).toBeTruthy();
    expect(botaoEditar).toHaveFocus();
  });

  it("Enter durante composição IME na edição inline não aplica nem fecha", async () => {
    const user = userEvent.setup();
    montar({ contracheques: [LIDO_1] });

    await user.click(screen.getByRole("button", { name: "Corrigir valores de JAN/2026" }));
    const campoValor = screen.getByLabelText("Líquido (R$)");
    await user.clear(campoValor);
    await user.type(campoValor, "6.123,45");

    const evComposing = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(evComposing, "isComposing", { value: true });
    campoValor.dispatchEvent(evComposing);
    expect(screen.getByLabelText("Líquido (R$)")).toBeTruthy();
    expect(screen.queryByText("ajustado")).toBeNull();

    fireEvent.keyDown(campoValor, { key: "Enter", keyCode: 229 });
    expect(screen.getByLabelText("Líquido (R$)")).toBeTruthy();
    expect(screen.queryByText("ajustado")).toBeNull();
  });

  it("Confirmar o 1 lido aplica rascunho válido aberto ou barra se o rascunho for inválido", async () => {
    const user = userEvent.setup();
    montar({ contracheques: [LIDO_1] });

    await user.click(screen.getByRole("button", { name: "Corrigir valores de JAN/2026" }));
    const campoValor = screen.getByLabelText("Líquido (R$)");
    const campoMes = screen.getByLabelText("Mês");

    await user.clear(campoValor);
    await user.type(campoValor, "0");
    await user.click(screen.getByRole("button", { name: "Confirmar o 1 lido" }));

    expect(invokeCommandMock).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(/valor líquido/i);
    expect(campoValor).toHaveFocus();

    invokeCommandMock.mockResolvedValueOnce({ guardados: [], recusados: [] });
    await user.clear(campoValor);
    await user.type(campoValor, "6.123,45");
    await user.clear(campoMes);
    await user.type(campoMes, "11/2026");
    await user.click(screen.getByRole("button", { name: "Confirmar o 1 lido" }));

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("proventos_historico_confirmar_lote", {
        itens: [{ ano: "2026", mes: "11", valorCentavos: 612345, caminho: LIDO_1.caminho }],
      }),
    );
  });

  it("contracheque não lido com mês já identificado permite corrigir o mês antes de guardar", async () => {
    invokeCommandMock.mockResolvedValueOnce({ guardados: [], recusados: [] });
    const user = userEvent.setup();
    const naoLidoComMes: Pendente = {
      ...NAO_LIDO,
      caminho: "C:/Docs/Contracheque_2026_11.pdf",
      arquivo: "Contracheque_2026_11.pdf",
      mesReferencia: "11",
      anoReferencia: "2026",
    };
    montar({ contracheques: [naoLidoComMes] });

    await user.click(screen.getByRole("button", { name: "Corrigir mês de NOV/2026" }));
    const campoMes = screen.getByLabelText(/^Mês/);
    expect(campoMes).toHaveValue("11/2026");

    await user.type(screen.getByLabelText(/^Líquido \(R\$\)/), "4.500,00");
    await user.clear(campoMes);
    await user.type(campoMes, "12/2026");
    await user.click(screen.getByRole("button", { name: /^Guardar/ }));

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("proventos_historico_confirmar_lote", {
        itens: [{ ano: "2026", mes: "12", valorCentavos: 450000, caminho: naoLidoComMes.caminho }],
      }),
    );
  });

  it("Escape nos botões Aplicar ou Cancelar também fecha edição sem vazar para o documento", async () => {
    const user = userEvent.setup();
    montar({ contracheques: [LIDO_1] });

    const botaoEditar = screen.getByRole("button", { name: "Corrigir valores de JAN/2026" });
    await user.click(botaoEditar);

    const spyDocumento = vi.fn();
    document.addEventListener("keydown", spyDocumento);
    try {
      screen.getByRole("button", { name: "Aplicar" }).focus();
      await user.keyboard("{Escape}");
      expect(spyDocumento).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Aplicar" })).toBeNull();
      expect(botaoEditar).toHaveFocus();

      await user.click(botaoEditar);
      screen.getByRole("button", { name: "Cancelar" }).focus();
      await user.keyboard("{Escape}");
      expect(spyDocumento).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Cancelar" })).toBeNull();
      expect(botaoEditar).toHaveFocus();
    } finally {
      document.removeEventListener("keydown", spyDocumento);
    }
  });

  it("Ctrl+Z nos campos da edição inline não propaga para atalhos pais", async () => {
    const user = userEvent.setup();
    montar({ contracheques: [LIDO_1] });

    await user.click(screen.getByRole("button", { name: "Corrigir valores de JAN/2026" }));
    const campoValor = screen.getByLabelText("Líquido (R$)");
    const ctrlZNoDoc = vi.fn();
    const ouvinte = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key.toLowerCase() === "z") ctrlZNoDoc(e);
    };
    document.addEventListener("keydown", ouvinte);
    try {
      campoValor.focus();
      await user.keyboard("{Control>}z{/Control}");
    } finally {
      document.removeEventListener("keydown", ouvinte);
    }
    expect(ctrlZNoDoc).not.toHaveBeenCalled();
  });

  it("ajuste apenas no mês preserva «Do bruto ao líquido», e restaurar valor original devolve selo «lido»", async () => {
    const user = userEvent.setup();
    montar({ contracheques: [LIDO_1] });

    await user.click(screen.getByRole("button", { name: "Corrigir valores de JAN/2026" }));
    const campoMes = screen.getByLabelText("Mês");
    await user.clear(campoMes);
    await user.type(campoMes, "11/2026");
    await user.click(screen.getByRole("button", { name: "Aplicar" }));

    expect(screen.getByText("ajustado")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Contracheque · NOV\/2026/ }));
    expect(screen.getByRole("group", { name: "Do bruto ao líquido" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Corrigir valores de NOV/2026" }));
    const campoMes2 = screen.getByLabelText("Mês");
    await user.clear(campoMes2);
    await user.type(campoMes2, "01/2026");
    await user.click(screen.getByRole("button", { name: "Aplicar" }));

    expect(screen.queryByText("ajustado")).toBeNull();
    expect(screen.getByText("lido")).toBeTruthy();
  });

  it("corrigir e aplicar linha recusada por mes_ja_confirmado limpa a recusa e permite reenviar", async () => {
    invokeCommandMock.mockResolvedValueOnce({
      guardados: [],
      recusados: [{ caminho: LIDO_1.caminho, codigo: "mes_ja_confirmado" }],
    });
    const user = userEvent.setup();
    montar({ contracheques: [LIDO_1, LIDO_2] });

    await user.click(screen.getByRole("button", { name: "Confirmar os 2 lidos" }));
    expect(await screen.findByRole("button", { name: /^Tirar da Caixa/ })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Corrigir valores de JAN/2026" }));
    const campoMes = screen.getByLabelText("Mês");
    await user.clear(campoMes);
    await user.type(campoMes, "11/2026");
    await user.click(screen.getByRole("button", { name: "Aplicar" }));

    expect(screen.queryByRole("button", { name: /^Tirar da Caixa/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Confirmar os 2 lidos" })).toBeTruthy();
  });

  it("linha não lida valida aria-invalid e limpa erro ao digitar sem apagar erro do lote", async () => {
    invokeCommandMock.mockResolvedValueOnce({
      guardados: [],
      recusados: [{ caminho: LIDO_1.caminho, codigo: "mes_ja_confirmado" }],
    });
    const user = userEvent.setup();
    montar({ contracheques: [LIDO_1, NAO_LIDO] });

    await user.click(screen.getByRole("button", { name: "Confirmar o 1 lido" }));
    expect(await screen.findByText("Nenhum contracheque foi guardado. Veja o motivo em cada linha.")).toBeTruthy();

    const campoValor = screen.getByLabelText(/^Líquido \(R\$\)/);
    expect(campoValor).toHaveAttribute("aria-invalid", "false");

    await user.click(screen.getByRole("button", { name: /^Guardar/ }));
    expect(campoValor).toHaveAttribute("aria-invalid", "true");
    expect(campoValor).toHaveAttribute("aria-describedby");

    await user.type(campoValor, "4500,00");
    expect(campoValor).toHaveAttribute("aria-invalid", "false");
    expect(campoValor).not.toHaveAttribute("aria-describedby");
    expect(screen.getByText("Nenhum contracheque foi guardado. Veja o motivo em cada linha.")).toBeTruthy();
  });

  it("limpa ajuste e edição quando o contracheque sai da lista e volta depois", async () => {
    const user = userEvent.setup();
    const { atualizarContracheques } = montar({ contracheques: [LIDO_1, LIDO_2] });

    await user.click(screen.getByRole("button", { name: "Corrigir valores de JAN/2026" }));
    const campoValor = screen.getByLabelText("Líquido (R$)");
    await user.clear(campoValor);
    await user.type(campoValor, "6.123,45");
    await user.click(screen.getByRole("button", { name: "Aplicar" }));
    expect(screen.getByText("ajustado")).toBeTruthy();

    atualizarContracheques([LIDO_2]);
    atualizarContracheques([LIDO_1, LIDO_2]);

    expect(screen.queryByText("ajustado")).toBeNull();
    expect(screen.getByText("R$ 5.000,00")).toBeTruthy();
  });

  it("Confirmar o 1 lido inclui linha antes recusada quando ela está aberta em edição válida", async () => {
    invokeCommandMock.mockResolvedValueOnce({
      guardados: [],
      recusados: [{ caminho: LIDO_1.caminho, codigo: "mes_ja_confirmado" }],
    });
    const user = userEvent.setup();
    montar({ contracheques: [LIDO_1, LIDO_2] });

    await user.click(screen.getByRole("button", { name: "Confirmar os 2 lidos" }));
    expect(await screen.findByRole("button", { name: /^Tirar da Caixa/ })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Corrigir valores de JAN/2026" }));
    const campoMes = screen.getByLabelText("Mês");
    await user.clear(campoMes);
    await user.type(campoMes, "11/2026");

    invokeCommandMock.mockResolvedValueOnce({ guardados: [], recusados: [] });
    await user.click(screen.getByRole("button", { name: "Confirmar o 1 lido" }));

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenLastCalledWith("proventos_historico_confirmar_lote", {
        itens: [
          { ano: "2026", mes: "11", valorCentavos: 500000, caminho: LIDO_1.caminho },
          { ano: "2026", mes: "02", valorCentavos: 520000, caminho: LIDO_2.caminho },
        ],
      }),
    );
  });

  it("(B-VG-7) limpa erroLote ao tirar contracheque da caixa ou guardar linha individual com sucesso", async () => {
    const user = userEvent.setup();

    // Caso 1: tirar linha recusada da caixa limpa erroLote
    invokeCommandMock.mockResolvedValueOnce({
      guardados: [],
      recusados: [{ caminho: LIDO_1.caminho, codigo: "mes_ja_confirmado" }],
    });
    const r1 = montar({ contracheques: [LIDO_1, NAO_LIDO] });

    await user.click(screen.getByRole("button", { name: "Confirmar o 1 lido" }));
    expect(await screen.findByText("Nenhum contracheque foi guardado. Veja o motivo em cada linha.")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /^Tirar da Caixa/ }));
    await waitFor(() =>
      expect(screen.queryByText("Nenhum contracheque foi guardado. Veja o motivo em cada linha.")).toBeNull(),
    );
    r1.unmount();

    // Caso 2: guardar linha individual com sucesso limpa erroLote anterior
    invokeCommandMock.mockResolvedValueOnce({
      guardados: [],
      recusados: [{ caminho: LIDO_1.caminho, codigo: "mes_ja_confirmado" }],
    });
    montar({ contracheques: [LIDO_1, NAO_LIDO] });

    await user.click(screen.getByRole("button", { name: "Confirmar o 1 lido" }));
    expect(await screen.findByText("Nenhum contracheque foi guardado. Veja o motivo em cada linha.")).toBeTruthy();

    await user.type(screen.getByLabelText(/^Líquido \(R\$\)/), "4500,00");
    await user.type(screen.getByLabelText(/^Mês/), "11/2026");
    invokeCommandMock.mockResolvedValueOnce({
      guardados: [{ ano: "2026", mes: "11", valorCentavos: 450000 }],
      recusados: [],
    });
    await user.click(screen.getByRole("button", { name: /^Guardar/ }));

    await waitFor(() =>
      expect(screen.queryByText("Nenhum contracheque foi guardado. Veja o motivo em cada linha.")).toBeNull(),
    );
  });

  it("(B2-VG-6) limpa Tirar da Caixa em NAO_LIDO quando nova tentativa falha com outro código ou erro", async () => {
    const user = userEvent.setup();
    invokeCommandMock.mockResolvedValueOnce({
      guardados: [],
      recusados: [{ caminho: NAO_LIDO.caminho, codigo: "mes_ja_confirmado" }],
    });
    montar({ contracheques: [NAO_LIDO] });

    await user.type(screen.getByLabelText(/^Líquido \(R\$\)/), "4500,00");
    await user.type(screen.getByLabelText(/^Mês/), "01/2026");
    await user.click(screen.getByRole("button", { name: /^Guardar/ }));

    expect(await screen.findByRole("button", { name: /^Tirar da Caixa/ })).toBeTruthy();

    const campoMes = screen.getByLabelText(/^Mês/);
    await user.clear(campoMes);
    await user.type(campoMes, "02/2026");
    invokeCommandMock.mockResolvedValueOnce({
      guardados: [],
      recusados: [{ caminho: NAO_LIDO.caminho, codigo: "interno" }],
    });
    await user.click(screen.getByRole("button", { name: /^Guardar/ }));

    expect(await screen.findByText("Não deu para guardar este contracheque.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Tirar da Caixa/ })).toBeNull();
  });

  it("(B2-VG-6) linha individual em voo marca Guardar como aria-disabled, inputs readOnly e trava concorrência com o lote", async () => {
    const user = userEvent.setup();
    let resolverIndividual: (v: unknown) => void = () => {};
    invokeCommandMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolverIndividual = resolve;
        }),
    );
    montar({ contracheques: [LIDO_1, NAO_LIDO] });

    const campoValor = screen.getByLabelText(/^Líquido \(R\$\)/);
    const campoMes = screen.getByLabelText(/^Mês/);
    await user.type(campoValor, "4500,00");
    await user.type(campoMes, "03/2026");

    const btnGuardar = screen.getByRole("button", { name: /^Guardar/ });
    await user.click(btnGuardar);

    await waitFor(() => expect(btnGuardar).toHaveAttribute("aria-disabled", "true"));
    expect(campoValor).toHaveAttribute("readOnly");
    expect(campoMes).toHaveAttribute("readOnly");

    // Com linha individual em voo, clicar Confirmar o 1 lido não dispara chamada concorrente
    await user.click(screen.getByRole("button", { name: "Confirmar o 1 lido" }));
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);

    resolverIndividual({ guardados: [], recusados: [] });
    await waitFor(() => expect(btnGuardar).not.toHaveAttribute("aria-disabled", "true"));

    // Agora com lote em voo, clicar Guardar em NAO_LIDO também não dispara segunda chamada
    let resolverLote: (v: unknown) => void = () => {};
    invokeCommandMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolverLote = resolve;
        }),
    );
    await user.click(screen.getByRole("button", { name: "Confirmar o 1 lido" }));
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledTimes(2));

    await user.click(btnGuardar);
    expect(invokeCommandMock).toHaveBeenCalledTimes(2);

    resolverLote({ guardados: [], recusados: [] });
  });

  it("(INT-VG-M3) Escape no campo Mês de não lido fecha só o campo Mês sem vazar e devolve o foco ao lápis", async () => {
    const user = userEvent.setup();
    const naoLidoComMes: Pendente = {
      ...NAO_LIDO,
      caminho: "C:/Docs/Contracheque_2026_11.pdf",
      arquivo: "Contracheque_2026_11.pdf",
      mesReferencia: "11",
      anoReferencia: "2026",
    };
    montar({ contracheques: [naoLidoComMes] });

    const lapis = screen.getByRole("button", { name: "Corrigir mês de NOV/2026" });
    await user.click(lapis);
    expect(screen.getByLabelText("Mês de NOV/2026")).toHaveFocus();

    const spyDocumento = vi.fn();
    document.addEventListener("keydown", spyDocumento);
    try {
      await user.keyboard("{Escape}");
    } finally {
      document.removeEventListener("keydown", spyDocumento);
    }

    expect(spyDocumento).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Mês de NOV/2026")).toBeNull();
    expect(screen.getByRole("button", { name: "Corrigir mês de NOV/2026" })).toHaveFocus();
  });

  it("(INT-VG-M3) guardarLinhaIndividual e confirmarLoteTodos movem foco para listaRef quando há itens guardados", async () => {
    const user = userEvent.setup();
    invokeCommandMock.mockResolvedValueOnce({
      guardados: [
        {
          id: 1,
          ano: "2026",
          mes: "03",
          valorLiquidoCentavos: 450000,
          origem: "holerite",
          caminhoDocumento: NAO_LIDO.caminho,
          hashSha256: null,
          confirmadoEm: "2026-10-23T10:00:00Z",
          desfeitoEm: null,
        },
      ],
      recusados: [],
    });
    const r1 = montar({ contracheques: [LIDO_1, NAO_LIDO] });

    await user.type(screen.getByLabelText("Líquido (R$) de Holerite_Sem_Leitura.pdf"), "4500,00");
    await user.type(screen.getByLabelText("Mês de Holerite_Sem_Leitura.pdf"), "03/2026");
    await user.click(screen.getByRole("button", { name: "Guardar Holerite_Sem_Leitura.pdf" }));

    await waitFor(() => expect(screen.getByRole("list")).toHaveFocus());
    r1.unmount();

    invokeCommandMock.mockResolvedValueOnce({
      guardados: [
        {
          id: 2,
          ano: "2026",
          mes: "01",
          valorLiquidoCentavos: 500000,
          origem: "holerite",
          caminhoDocumento: LIDO_1.caminho,
          hashSha256: null,
          confirmadoEm: "2026-10-23T10:00:00Z",
          desfeitoEm: null,
        },
      ],
      recusados: [],
    });
    montar({ contracheques: [LIDO_1, NAO_LIDO] });

    await user.click(screen.getByRole("button", { name: "Confirmar o 1 lido" }));
    await waitFor(() => expect(screen.getByRole("list")).toHaveFocus());
  });

  it("(INT-VG-M4) controles por linha têm aria-label distinto com rótulo visível no início e id limpo", async () => {
    const user = userEvent.setup();
    const naoLido2: Pendente = {
      ...NAO_LIDO,
      caminho: "C:/Docs/Pasta Com Espaco/Outro_Contracheque.pdf",
      arquivo: "Outro_Contracheque.pdf",
    };
    invokeCommandMock.mockResolvedValueOnce({
      guardados: [],
      recusados: [
        { caminho: LIDO_1.caminho, codigo: "mes_ja_confirmado" },
        { caminho: LIDO_2.caminho, codigo: "mes_ja_confirmado" },
      ],
    });
    montar({ contracheques: [LIDO_1, LIDO_2, NAO_LIDO, naoLido2] });

    const valor1 = screen.getByLabelText("Líquido (R$) de Holerite_Sem_Leitura.pdf");
    const valor2 = screen.getByLabelText("Líquido (R$) de Outro_Contracheque.pdf");
    const mes1 = screen.getByLabelText("Mês de Holerite_Sem_Leitura.pdf");
    const mes2 = screen.getByLabelText("Mês de Outro_Contracheque.pdf");
    expect(valor1.id).toMatch(/-valor-\d+$/);
    expect(valor2.id).toMatch(/-valor-\d+$/);
    expect(valor1.id).not.toBe(valor2.id);
    expect(mes1.id).toMatch(/-mes-\d+$/);
    expect(mes2.id).toMatch(/-mes-\d+$/);
    expect(mes1.id).not.toContain("/");
    expect(mes2.id).not.toContain(" ");

    expect(screen.getByRole("button", { name: "Guardar Holerite_Sem_Leitura.pdf" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Guardar Outro_Contracheque.pdf" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Confirmar os 2 lidos" }));
    expect(await screen.findByRole("button", { name: "Tirar da Caixa: JAN/2026" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tirar da Caixa: FEV/2026" })).toBeInTheDocument();
  });

  it("(INT-VG-M5) lápis de lido recebe aria-disabled durante envio do lote e mutações expõem aria-busy", async () => {
    const user = userEvent.setup();
    let resolverLote: (v: unknown) => void = () => {};
    invokeCommandMock.mockImplementationOnce(() => new Promise((r) => (resolverLote = r)));
    montar({ contracheques: [LIDO_1, NAO_LIDO] });

    const btnConfirmarLote = screen.getByRole("button", { name: "Confirmar o 1 lido" });
    await user.click(btnConfirmarLote);

    const lapisLido = screen.getByRole("button", { name: "Corrigir valores de JAN/2026" });
    await waitFor(() => {
      expect(lapisLido).toHaveAttribute("aria-disabled", "true");
      expect(btnConfirmarLote).toHaveAttribute("aria-busy", "true");
    });

    resolverLote({ guardados: [], recusados: [] });
    await waitFor(() => expect(lapisLido).not.toHaveAttribute("aria-disabled", "true"));

    let resolverLinha: (v: unknown) => void = () => {};
    invokeCommandMock.mockImplementationOnce(() => new Promise((r) => (resolverLinha = r)));
    await user.type(screen.getByLabelText("Líquido (R$) de Holerite_Sem_Leitura.pdf"), "4500,00");
    await user.type(screen.getByLabelText("Mês de Holerite_Sem_Leitura.pdf"), "03/2026");
    const btnGuardar = screen.getByRole("button", { name: "Guardar Holerite_Sem_Leitura.pdf" });
    await user.click(btnGuardar);

    await waitFor(() => {
      expect(btnGuardar).toHaveAttribute("aria-busy", "true");
      expect(btnGuardar.closest("li")).toHaveAttribute("aria-busy", "true");
    });
    resolverLinha({ guardados: [], recusados: [] });
  });
});
