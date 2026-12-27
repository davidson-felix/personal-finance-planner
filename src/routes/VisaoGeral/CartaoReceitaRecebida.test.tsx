import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Pendente } from "@/hooks/useCaixaEntrada";
import { criarQueryClient } from "@/lib/queryClient";
import type { LinhaReceitaExtraDto } from "@/types/renda";
import { CartaoReceitaRecebida } from "./CartaoReceitaRecebida";

const invokeCommandMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

const RECEITA_PENDENTE: Pendente = {
  caminho: "C:/Docs/Caixa de entrada/pix.pdf",
  arquivo: "pix.pdf",
  motivo: "Pix recebido",
  duplicado: false,
  nomeSugerido: "pix",
  valorCentavos: 12345,
  dataPagamento: "2026-10-15",
  destinatario: "Fulano de Tal",
  categoriaSugerida: null,
  naoGastoSugerido: false,
  tipo: "receitaRecebida",
  liquidoCentavos: null,
  mesReferencia: null,
  anoReferencia: null,
};

function montar(props?: Partial<Parameters<typeof CartaoReceitaRecebida>[0]>) {
  const aoPular = vi.fn();
  const aoRegistrado = vi.fn();
  const aoDescartado = vi.fn();
  const res = render(
    <QueryClientProvider client={criarQueryClient()}>
      <CartaoReceitaRecebida
        pendente={RECEITA_PENDENTE}
        posicao="1 de 1"
        aoPular={aoPular}
        aoRegistrado={aoRegistrado}
        aoDescartado={aoDescartado}
        {...props}
      />
    </QueryClientProvider>,
  );
  return { ...res, aoPular, aoRegistrado, aoDescartado };
}

describe("CartaoReceitaRecebida", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    invokeCommandMock.mockResolvedValue(null);
  });

  it("renderiza campos lidos e botão Registrar como receita extra habilitado", async () => {
    montar();
    expect(screen.getByText("Pix recebido")).toBeTruthy();
    expect(screen.getByText("pix.pdf")).toBeTruthy();
    expect(screen.getByText("1 de 1")).toBeTruthy();
    expect(screen.getByText("Fulano de Tal")).toBeTruthy();

    const valorInput = screen.getByLabelText("Valor (R$)") as HTMLInputElement;
    expect(valorInput.value).toBe("123,45");

    const dataInput = screen.getByLabelText("Data do recebimento") as HTMLInputElement;
    expect(dataInput.value).toBe("15/10/2026");

    const descInput = screen.getByLabelText("Descrição") as HTMLInputElement;
    expect(descInput.value).toBe("Recebido de Fulano de Tal");

    const btnRegistrar = screen.getByRole("button", { name: "Registrar como receita extra" });
    expect(btnRegistrar).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "Não é receita" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pular" })).toBeTruthy();
  });

  it("sem valor ou data, botão primário desabilitado e texto de aviso visível", async () => {
    montar({
      pendente: {
        ...RECEITA_PENDENTE,
        valorCentavos: null,
        dataPagamento: null,
      },
    });

    expect(screen.getByText("Não consegui ler o valor/data: preencha para registrar.")).toBeTruthy();
    const btnRegistrar = screen.getByRole("button", { name: "Registrar como receita extra" });
    expect(btnRegistrar).toBeDisabled();

    // Preenche valor e data
    fireEvent.change(screen.getByLabelText("Valor (R$)"), { target: { value: "50,00" } });
    expect(btnRegistrar).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Data do recebimento"), { target: { value: "20/10/2026" } });
    expect(btnRegistrar).not.toBeDisabled();
  });

  it("Enter e clique duplo registram uma vez só com useTravaDeEnvio", async () => {
    let resolver: ((res: LinhaReceitaExtraDto) => void) | null = null;
    const linhaRetorno: LinhaReceitaExtraDto = {
      id: 10,
      dataRecebimento: "2026-10-15",
      valorCentavos: 12345,
      descricao: "Recebido de Fulano de Tal",
      tipo: "outro",
      criadoEm: "2026-10-15T12:00:00Z",
    };

    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "caixa_registrar_receita") {
        return new Promise((resolve) => {
          resolver = resolve;
        });
      }
      return Promise.resolve(null);
    });

    const { container, aoRegistrado } = montar();

    // Enter fora de botão
    fireEvent.keyDown(container.firstChild as HTMLElement, { key: "Enter" });
    fireEvent.keyDown(container.firstChild as HTMLElement, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Registrando…" }));

    await waitFor(() => {
      const chamadas = invokeCommandMock.mock.calls.filter(([cmd]) => cmd === "caixa_registrar_receita");
      expect(chamadas).toHaveLength(1);
      expect(chamadas[0][1]).toEqual({
        caminho: RECEITA_PENDENTE.caminho,
        dataRecebimento: "2026-10-15",
        valorCentavos: 12345,
        descricao: "Recebido de Fulano de Tal",
        tipo: "outro",
      });
    });

    resolver!(linhaRetorno);
    await waitFor(() => expect(aoRegistrado).toHaveBeenCalledWith(linhaRetorno));
  });

  it("erro do Rust é mostrado como veio num alert", async () => {
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "caixa_registrar_receita") {
        return Promise.reject({
          codigo: "receita_extra_invalida",
          mensagem: "Confira a data, o valor e a descrição da receita extra.",
        });
      }
      return Promise.resolve(null);
    });

    montar();
    fireEvent.click(screen.getByRole("button", { name: "Registrar como receita extra" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Confira a data, o valor e a descrição da receita extra.");
  });

  it("Não é receita exige confirmação em 2 passos, envia toast claro e chama caixa_lixeira + aoDescartado", async () => {
    invokeCommandMock.mockResolvedValue(null);
    const toastSpy = vi.spyOn(toast, "success");
    const { aoDescartado } = montar();

    const btnLixeira = screen.getByRole("button", { name: "Não é receita" });
    expect(btnLixeira.className).not.toContain("bg-destructive");
    expect(btnLixeira.className).toContain("border-input");
    fireEvent.click(btnLixeira);

    expect(invokeCommandMock.mock.calls.filter(([cmd]) => cmd === "caixa_lixeira")).toHaveLength(0);
    const btnConfirmar = screen.getByRole("button", { name: "Confirmar Lixeira?" });
    expect(btnConfirmar).toBeInTheDocument();
    fireEvent.click(btnConfirmar);

    await waitFor(() => {
      const chamadas = invokeCommandMock.mock.calls.filter(([cmd]) => cmd === "caixa_lixeira");
      expect(chamadas).toHaveLength(1);
      expect(chamadas[0][1]).toEqual({ caminho: RECEITA_PENDENTE.caminho });
      expect(toastSpy).toHaveBeenCalledWith("Foi para a Lixeira.", expect.any(Object));
      expect(aoDescartado).toHaveBeenCalled();
    });
    toastSpy.mockRestore();
  });

  it("INT-VG-P3: Esc desarma «Confirmar Lixeira?» sem propagar para o pai e troca de item também desarma", async () => {
    const aoTeclarPai = vi.fn();
    const aoPular = vi.fn();
    const aoRegistrado = vi.fn();
    const aoDescartado = vi.fn();
    const { rerender } = render(
      <div onKeyDown={aoTeclarPai}>
        <QueryClientProvider client={criarQueryClient()}>
          <CartaoReceitaRecebida
            pendente={RECEITA_PENDENTE}
            posicao="1 de 2"
            aoPular={aoPular}
            aoRegistrado={aoRegistrado}
            aoDescartado={aoDescartado}
          />
        </QueryClientProvider>
      </div>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Não é receita" }));
    const btnConfirmar = screen.getByRole("button", { name: "Confirmar Lixeira?" });
    fireEvent.keyDown(btnConfirmar, { key: "Escape" });

    expect(screen.getByRole("button", { name: "Não é receita" })).toBeInTheDocument();
    expect(aoTeclarPai).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Não é receita" }));
    expect(screen.getByRole("button", { name: "Confirmar Lixeira?" })).toBeInTheDocument();

    rerender(
      <div onKeyDown={aoTeclarPai}>
        <QueryClientProvider client={criarQueryClient()}>
          <CartaoReceitaRecebida
            pendente={{ ...RECEITA_PENDENTE, caminho: "C:/Docs/Caixa de entrada/pix2.pdf", arquivo: "pix2.pdf" }}
            posicao="2 de 2"
            aoPular={aoPular}
            aoRegistrado={aoRegistrado}
            aoDescartado={aoDescartado}
          />
        </QueryClientProvider>
      </div>,
    );
    expect(screen.getByRole("button", { name: "Não é receita" })).toBeInTheDocument();
  });

  it("Pular chama aoPular sem chamar nenhum comando", () => {
    const { aoPular } = montar();
    fireEvent.click(screen.getByRole("button", { name: "Pular" }));
    expect(aoPular).toHaveBeenCalled();
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });

  it("ao montar, o campo Valor tem o foco", () => {
    montar();
    const campoValor = screen.getByLabelText("Valor (R$)");
    expect(campoValor).toHaveFocus();
  });

  it("durante o envio os inputs ficam readOnly e ao falhar o registro o campo Valor mantém o foco", async () => {
    let rejeitar: ((erro: unknown) => void) | null = null;
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "caixa_registrar_receita") {
        return new Promise((_, reject) => {
          rejeitar = reject;
        });
      }
      return Promise.resolve(null);
    });

    const user = userEvent.setup();
    montar();
    const campoValor = screen.getByLabelText("Valor (R$)");
    const campoData = screen.getByLabelText("Data do recebimento");
    const campoDesc = screen.getByLabelText("Descrição");

    await user.click(campoValor);
    expect(campoValor).toHaveFocus();

    await user.keyboard("{Enter}");

    // Durante o envio em voo: inputs devem ser readOnly e não disabled (preserva foco e valor)
    expect(campoValor).toHaveAttribute("readOnly");
    expect(campoValor).not.toBeDisabled();
    expect(campoData).toHaveAttribute("readOnly");
    expect(campoData).not.toBeDisabled();
    expect(campoDesc).toHaveAttribute("readOnly");
    expect(campoDesc).not.toBeDisabled();

    rejeitar!({
      codigo: "receita_extra_invalida",
      mensagem: "Confira a data, o valor e a descrição da receita extra.",
    });

    await screen.findByRole("alert");
    expect(campoValor).toHaveFocus();
  });

  // B-VG-6 (varredura 03/11): sem função de rótulo o seletor mostrava o valor cru («outro»).
  it("o seletor Tipo mostra o rótulo, não o valor interno", async () => {
    Element.prototype.scrollIntoView = () => {};
    montar();
    const seletor = screen.getByRole("combobox", { name: "Tipo" });
    expect(seletor).toHaveTextContent("Outro");
    expect(seletor).not.toHaveTextContent("outro");
    fireEvent.click(seletor);
    const opcao = await screen.findByRole("option", { name: "Freelance" });
    fireEvent.keyDown(opcao, { key: "Enter" });
    await waitFor(() => expect(seletor).toHaveTextContent("Freelance"));
  });

  // B-VG-2 (varredura 03/11): o Enter da lista do Tipo subia ao cartão e registrava com o tipo antigo.
  it("Enter numa opção do Tipo escolhe o tipo e não registra; o Enter seguinte registra com ele", async () => {
    Element.prototype.scrollIntoView = () => {};
    montar();
    const seletor = screen.getByRole("combobox", { name: "Tipo" });
    fireEvent.click(seletor);
    const opcao = await screen.findByRole("option", { name: "Freelance" });
    fireEvent.keyDown(opcao, { key: "Enter" });
    await waitFor(() => expect(seletor.textContent).toMatch(/freelance/i));
    expect(invokeCommandMock.mock.calls.filter(([cmd]) => cmd === "caixa_registrar_receita")).toHaveLength(0);

    fireEvent.keyDown(screen.getByLabelText("Valor (R$)"), { key: "Enter" });
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "caixa_registrar_receita",
        expect.objectContaining({ tipo: "freelance" }),
      ),
    );
  });

  it("digitar data com 6 dígitos aplica máscara 09/10/26 e Enter expande para 09/10/2026 registrando a receita", async () => {
    let chamadaPayload: unknown = null;
    invokeCommandMock.mockImplementation((cmd: string, args: unknown) => {
      if (cmd === "caixa_registrar_receita") {
        chamadaPayload = args;
        return Promise.resolve({
          id: 1,
          dataRecebimento: "2026-10-09",
          valorCentavos: 12345,
          descricao: "Recebido de Fulano de Tal",
          tipo: "outro",
          criadoEm: "2026-10-09T12:00:00Z",
        });
      }
      return Promise.resolve(null);
    });

    const user = userEvent.setup();
    montar();

    const campoData = screen.getByLabelText("Data do recebimento");
    await user.clear(campoData);
    await user.type(campoData, "091026");
    expect(campoData).toHaveValue("09/10/26");

    await user.keyboard("{Enter}");

    expect(campoData).toHaveValue("09/10/2026");
    await waitFor(() => {
      expect(chamadaPayload).toEqual({
        caminho: RECEITA_PENDENTE.caminho,
        dataRecebimento: "2026-10-09",
        valorCentavos: 12345,
        descricao: "Recebido de Fulano de Tal",
        tipo: "outro",
      });
    });
  });

  it("durante o envio o seletor Tipo fica readOnly com aria-disabled e mantém o foco", async () => {
    let resolver: ((res: LinhaReceitaExtraDto) => void) | null = null;
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "caixa_registrar_receita") {
        return new Promise((resolve) => {
          resolver = resolve;
        });
      }
      return Promise.resolve(null);
    });

    const user = userEvent.setup();
    const { aoRegistrado } = montar();
    const seletor = screen.getByRole("combobox", { name: "Tipo" });
    await user.click(screen.getByRole("button", { name: "Registrar como receita extra" }));

    seletor.focus();
    expect(seletor).toHaveFocus();
    expect(seletor).not.toBeDisabled();
    expect(seletor).toHaveAttribute("aria-disabled", "true");
    expect(seletor).toHaveAttribute("aria-readonly", "true");
    expect(seletor).toHaveFocus();

    const linha: LinhaReceitaExtraDto = {
      id: 10,
      dataRecebimento: "2026-10-15",
      valorCentavos: 12345,
      descricao: "Recebido de Fulano de Tal",
      tipo: "outro",
      criadoEm: "2026-10-15T12:00:00Z",
    };
    resolver!(linha);
    await waitFor(() => expect(aoRegistrado).toHaveBeenCalledWith(linha));
  });

  it("Enter no campo Data com data inválida (321026) expande para 32/10/2026, avisa e não registra", async () => {
    invokeCommandMock.mockResolvedValue(null);
    const user = userEvent.setup();
    montar();

    const campoData = screen.getByLabelText("Data do recebimento");
    await user.clear(campoData);
    await user.type(campoData, "321026");
    expect(campoData).toHaveValue("32/10/26");

    await user.keyboard("{Enter}");

    expect(campoData).toHaveValue("32/10/2026");
    expect(await screen.findByRole("alert")).toHaveTextContent("Data inválida. Use DD/MM/AAAA.");
    expect(invokeCommandMock.mock.calls.filter(([cmd]) => cmd === "caixa_registrar_receita")).toHaveLength(0);
  });

  it("(B-VG-8) clicar ou teclar no seletor Tipo durante envio nao abre o popup e preserva o foco", async () => {
    Element.prototype.scrollIntoView = () => {};
    let resolver: ((res: LinhaReceitaExtraDto) => void) | null = null;
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "caixa_registrar_receita") {
        return new Promise((resolve) => {
          resolver = resolve;
        });
      }
      return Promise.resolve(null);
    });

    const user = userEvent.setup();
    const { aoRegistrado } = montar();
    const seletor = screen.getByRole("combobox", { name: "Tipo" });

    await user.click(screen.getByRole("button", { name: "Registrar como receita extra" }));

    expect(seletor).not.toBeDisabled();
    expect(seletor).toHaveAttribute("aria-disabled", "true");

    await user.click(seletor);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(seletor).toHaveFocus();

    await user.keyboard("{ArrowDown}");
    expect(screen.queryByRole("listbox")).toBeNull();

    const linha: LinhaReceitaExtraDto = {
      id: 11,
      dataRecebimento: "2026-10-15",
      valorCentavos: 12345,
      descricao: "Recebido de Fulano de Tal",
      tipo: "outro",
      criadoEm: "2026-10-15T12:00:00Z",
    };
    resolver!(linha);
    await waitFor(() => expect(aoRegistrado).toHaveBeenCalledWith(linha));
  });

  it("INT-VG-P4: em voo mostra aria-busy e rótulo «Registrando…»/«Descartando…» no botão ativo", async () => {
    let resolverReg: ((res: LinhaReceitaExtraDto) => void) | null = null;
    let resolverLix: ((res: null) => void) | null = null;
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "caixa_registrar_receita") {
        return new Promise((resolve) => {
          resolverReg = resolve;
        });
      }
      if (cmd === "caixa_lixeira") {
        return new Promise((resolve) => {
          resolverLix = resolve;
        });
      }
      return Promise.resolve(null);
    });

    const { unmount } = montar();
    fireEvent.click(screen.getByRole("button", { name: "Registrar como receita extra" }));
    const btnRegEmVoo = screen.getByRole("button", { name: "Registrando…" });
    expect(btnRegEmVoo).toHaveAttribute("aria-busy", "true");
    await waitFor(() => expect(resolverReg).not.toBeNull());
    resolverReg!({
      id: 1,
      dataRecebimento: "2026-10-15",
      valorCentavos: 12345,
      descricao: "Recebido de Fulano de Tal",
      tipo: "outro",
      criadoEm: "2026-10-15T12:00:00Z",
    });
    unmount();

    montar();
    fireEvent.click(screen.getByRole("button", { name: "Não é receita" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Lixeira?" }));
    const btnLixEmVoo = screen.getByRole("button", { name: "Descartando…" });
    expect(btnLixEmVoo).toHaveAttribute("aria-busy", "true");
    await waitFor(() => expect(resolverLix).not.toBeNull());
    resolverLix!(null);
  });

  it("INT-VG-P4: falha de validação de data liga aria-invalid/aria-describedby, foca Data e onChange limpa o erro", async () => {
    invokeCommandMock.mockResolvedValue(null);
    const user = userEvent.setup();
    montar();

    const campoData = screen.getByLabelText("Data do recebimento");
    await user.clear(campoData);
    await user.type(campoData, "321026");
    await user.click(screen.getByLabelText("Valor (R$)"));
    await user.keyboard("{Enter}");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveAttribute("id", "caixa-receita-erro");
    expect(campoData).toHaveAttribute("aria-invalid", "true");
    expect(campoData).toHaveAttribute("aria-describedby", "caixa-receita-erro");
    expect(campoData).toHaveFocus();

    await user.type(campoData, "1");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(campoData).not.toHaveAttribute("aria-invalid");
  });

  it("INT-VG-P7: todos os <label> têm htmlFor ligado a controle existente e «De quem» é texto simples", () => {
    const { container } = montar();
    const labels = Array.from(container.querySelectorAll("label"));
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) {
      const htmlFor = label.getAttribute("for");
      expect(htmlFor).toBeTruthy();
      expect(document.getElementById(htmlFor!)).not.toBeNull();
    }
    const deQuem = screen.getByText("De quem");
    expect(deQuem.tagName).toBe("SPAN");
  });

  it("ajuste de revisão: contador de posição anuncia com aria-live/aria-atomic e falha na Lixeira desarma confirmação", async () => {
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "caixa_lixeira") return Promise.reject("erro de disco");
      return Promise.resolve(null);
    });
    montar({ posicao: "1 de 3" });

    const contador = screen.getByText("1 de 3");
    expect(contador).toHaveAttribute("aria-live", "polite");
    expect(contador).toHaveAttribute("aria-atomic", "true");

    fireEvent.click(screen.getByRole("button", { name: "Não é receita" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Lixeira?" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("erro de disco");
    expect(screen.getByRole("button", { name: "Não é receita" })).toBeInTheDocument();
  });
});
