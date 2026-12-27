import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { definirOculto } from "@/lib/privacidade";
import type { DocumentoAnotacoes, ItemAnotacao, StatusAnotacao } from "@/types/domain";
import { ColunasAnotacoes } from "./ColunasAnotacoes";

const PADRAO_DINHEIRO = /\d,\d{2}/;

function conta(linha: number, nome: string, status: StatusAnotacao | null, extra: Partial<ItemAnotacao> = {}): ItemAnotacao {
  return { linha, numero: linha, destaque: false, nome, dia: 10, valorCentavos: 10_000, status, ambiguo: false, atrasado: false, ...extra };
}

function doc(itens: ItemAnotacao[]): DocumentoAnotacoes {
  return { competencia: null, itens, ordemLeitura: itens.map((_, i) => i), livre: "", pendentes: 0 };
}

function montar(itens: ItemAnotacao[], extra: Partial<React.ComponentProps<typeof ColunasAnotacoes>> = {}) {
  const onMover = vi.fn();
  const onRemover = vi.fn();
  const resultado = render(
    <ColunasAnotacoes doc={doc(itens)} linhaEmVoo={null} onMover={onMover} onRemover={onRemover} {...extra} />,
  );
  return { ...resultado, onMover, onRemover };
}

const coluna = (nome: string) => screen.getByRole("region", { name: nome });

describe("ColunasAnotacoes", () => {
  it("cada conta aparece só na coluna certa, na ordem do arquivo", () => {
    montar([
      conta(1, "Luz", null),
      conta(2, "Água", "falta"),
      conta(3, "Internet", "parcial"),
      conta(4, "Aluguel", "ok"),
      conta(5, "Gás", null),
    ]);
    const nomes = (c: string) => within(coluna(c)).queryAllByText(/^(Luz|Água|Internet|Aluguel|Gás)$/).map((n) => n.textContent);
    expect(nomes("Buscar")).toEqual(["Luz", "Gás"]);
    expect(nomes("Pagar")).toEqual(["Água", "Internet"]);
    expect(nomes("Pago")).toEqual(["Aluguel"]);
  });

  it("o título de cada coluna diz quantas contas tem e a soma sai pelo valor das contas", () => {
    montar([conta(1, "Água", "falta", { valorCentavos: 60_000 }), conta(2, "Luz", "parcial", { valorCentavos: 35_000 }), conta(3, "Gás", null, { valorCentavos: null })]);
    expect(within(coluna("Pagar")).getByText("Pagar · 2")).toBeInTheDocument();
    expect(within(coluna("Pagar")).getByText(/950,00/)).toBeInTheDocument();
    expect(within(coluna("Buscar")).getByText("Buscar · 1")).toBeInTheDocument();
    expect(within(coluna("Buscar")).queryByText(PADRAO_DINHEIRO)).not.toBeInTheDocument();
  });

  it("coluna vazia diz o que falta, com o texto exato", () => {
    montar([]);
    expect(within(coluna("Buscar")).getByText("Nada para buscar.")).toBeInTheDocument();
    expect(within(coluna("Pagar")).getByText("Nada para pagar.")).toBeInTheDocument();
    expect(within(coluna("Pago")).getByText("Nenhuma conta paga ainda.")).toBeInTheDocument();
  });

  it("o botão da frente e o de trás mandam o status da tabela de movimentos", async () => {
    const user = userEvent.setup();
    const { onMover } = montar([conta(1, "Luz", null), conta(2, "Água", "falta"), conta(3, "Aluguel", "ok")]);

    await user.click(screen.getByRole("button", { name: "Luz: mover para Pagar" }));
    expect(onMover).toHaveBeenLastCalledWith(expect.objectContaining({ linha: 1 }), "falta");

    await user.click(screen.getByRole("button", { name: "Água: marcar como pago" }));
    expect(onMover).toHaveBeenLastCalledWith(expect.objectContaining({ linha: 2 }), "ok");

    await user.click(screen.getByRole("button", { name: "Água: voltar para Buscar" }));
    expect(onMover).toHaveBeenLastCalledWith(expect.objectContaining({ linha: 2 }), null);

    await user.click(screen.getByRole("button", { name: "Aluguel: voltar para Pagar" }));
    expect(onMover).toHaveBeenLastCalledWith(expect.objectContaining({ linha: 3 }), "falta");
    expect(onMover).toHaveBeenCalledTimes(4);
  });

  it("o alternador Parcial só existe em Pagar e vai de falta para parcial e volta", async () => {
    const user = userEvent.setup();
    const { onMover } = montar([conta(1, "Água", "falta"), conta(2, "Luz", "parcial"), conta(3, "Gás", null), conta(4, "Aluguel", "ok")]);

    const agua = screen.getByRole("button", { name: "Água: parcial" });
    const luz = screen.getByRole("button", { name: "Luz: parcial" });
    expect(agua).toHaveAttribute("aria-pressed", "false");
    expect(luz).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("button", { name: "Gás: parcial" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Aluguel: parcial" })).not.toBeInTheDocument();

    await user.click(agua);
    expect(onMover).toHaveBeenLastCalledWith(expect.objectContaining({ linha: 1 }), "parcial");
    await user.click(luz);
    expect(onMover).toHaveBeenLastCalledWith(expect.objectContaining({ linha: 2 }), "falta");

    await user.click(screen.getByRole("button", { name: "Luz: marcar como pago" }));
    expect(onMover).toHaveBeenLastCalledWith(expect.objectContaining({ linha: 2 }), "ok");
  });

  it("Enter e Espaço acionam o botão da frente, sem mouse", async () => {
    const user = userEvent.setup();
    const { onMover } = montar([conta(1, "Luz", null)]);
    screen.getByRole("button", { name: "Luz: mover para Pagar" }).focus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(onMover).toHaveBeenCalledTimes(2);
  });

  it("↓ anda para o cartão seguinte, inclusive de uma coluna para a outra, e Home e End vão às pontas", async () => {
    const user = userEvent.setup();
    montar([conta(1, "Luz", null), conta(2, "Água", "falta"), conta(3, "Aluguel", "ok")]);
    const luz = screen.getByRole("button", { name: "Luz: mover para Pagar" });
    const agua = screen.getByRole("button", { name: "Água: marcar como pago" });
    // em Pago não há botão da frente: o foco do cartão é o de voltar
    const aluguel = screen.getByRole("button", { name: "Aluguel: voltar para Pagar" });

    luz.focus();
    await user.keyboard("{ArrowDown}");
    expect(agua).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(aluguel).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(aluguel).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(agua).toHaveFocus();
    await user.keyboard("{Home}");
    expect(luz).toHaveFocus();
    await user.keyboard("{End}");
    expect(aluguel).toHaveFocus();
  });

  it("conta em voo fica aria-disabled e o clique não chama onMover", () => {
    const { onMover } = montar([conta(1, "Luz", null), conta(2, "Água", "falta")], { linhaEmVoo: 1 });
    const luz = screen.getByRole("button", { name: "Luz: mover para Pagar" });
    expect(luz).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(luz);
    expect(onMover).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Água: marcar como pago" })).not.toHaveAttribute("aria-disabled", "true");
  });

  it("conta ambígua mostra «Conferir», não tem botão de mover e ainda pode ser removida", async () => {
    const user = userEvent.setup();
    const { onRemover } = montar([conta(1, "Luz", "ok", { ambiguo: true })]);
    expect(screen.getByText("Conferir")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Luz: (mover|marcar|voltar|parcial)/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remover Luz" }));
    expect(onRemover).toHaveBeenCalledWith(expect.objectContaining({ linha: 1 }));
  });

  it("Enter segurado (repeat) não aciona nenhum botão do cartão, só o primeiro Enter", () => {
    const { onMover, onRemover } = montar([conta(1, "Luz", "falta"), conta(2, "Gás", null)]);
    const botoes = [
      screen.getByRole("button", { name: "Luz: marcar como pago" }),
      screen.getByRole("button", { name: "Luz: parcial" }),
      screen.getByRole("button", { name: "Luz: voltar para Buscar" }),
      screen.getByRole("button", { name: "Remover Luz" }),
      screen.getByRole("button", { name: "Gás: mover para Pagar" }),
    ];
    for (const botao of botoes) {
      // `fireEvent` devolve false quando o keydown teve o padrão cancelado (é o que impede o clique do Enter).
      expect(fireEvent.keyDown(botao, { key: "Enter", repeat: true }), botao.getAttribute("aria-label") ?? "").toBe(false);
      expect(fireEvent.keyDown(botao, { key: "Enter", repeat: false }), botao.getAttribute("aria-label") ?? "").toBe(true);
    }
    expect(onMover).not.toHaveBeenCalled();
    expect(onRemover).not.toHaveBeenCalled();
  });

  it("o selo «Conferir» é lido com espaço e o motivo, sem colar as palavras", () => {
    montar([conta(1, "Luz", null, { ambiguo: true })]);
    const selo = screen.getByText("Conferir", { exact: false });
    expect(selo.textContent).toBe("Conferir: a linha tem mais de um status");
  });

  it("dia, atraso e valor aparecem no cartão", () => {
    montar([conta(1, "Luz", null, { dia: 5 }), conta(2, "Água", "falta", { dia: 10, atrasado: true }), conta(3, "Gás", null, { dia: null })]);
    expect(screen.getByText("dia 5")).toBeInTheDocument();
    expect(screen.getByText("venceu dia 10")).toBeInTheDocument();
    expect(screen.queryByText(/dia null/)).not.toBeInTheDocument();
  });

  it("a privacidade esconde todo valor, o das contas e o da soma", () => {
    const { container } = montar([conta(1, "Luz", "falta", { valorCentavos: 18_000 }), conta(2, "Gás", null)]);
    expect(container.textContent).toMatch(PADRAO_DINHEIRO);
    act(() => definirOculto(true));
    expect(container.textContent).not.toMatch(PADRAO_DINHEIRO);
    act(() => definirOculto(false));
  });

  it("INT-EX-S4: Remover respeita emVoo e removendo com aria-disabled e guarda no clique", () => {
    const { onRemover, rerender } = montar([conta(1, "Luz", null), conta(2, "Água", null)], { linhaEmVoo: 1 });
    const removerLuz = screen.getByRole("button", { name: "Remover Luz" });
    const removerAgua = screen.getByRole("button", { name: "Remover Água" });

    expect(removerLuz).toHaveAttribute("aria-disabled", "true");
    expect(removerAgua).not.toHaveAttribute("aria-disabled", "true");
    fireEvent.click(removerLuz);
    expect(onRemover).not.toHaveBeenCalled();

    rerender(
      <ColunasAnotacoes
        doc={doc([conta(1, "Luz", null), conta(2, "Água", null)])}
        linhaEmVoo={null}
        removendo={true}
        onMover={vi.fn()}
        onRemover={onRemover}
      />,
    );
    expect(screen.getByRole("button", { name: "Remover Luz" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "Remover Água" })).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByRole("button", { name: "Remover Água" }));
    expect(onRemover).not.toHaveBeenCalled();
  });

  it("INT-EX-S10: ícones decorativos de Voltar e Remover têm aria-hidden='true'", () => {
    montar([conta(1, "Luz", "ok")]);
    const voltar = screen.getByRole("button", { name: "Luz: voltar para Pagar" });
    const remover = screen.getByRole("button", { name: "Remover Luz" });
    expect(voltar.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(remover.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it("exibe selo de parcela, avança/volta dentro dos limites e marca última", async () => {
    const user = userEvent.setup();
    const onDefinirParcela = vi.fn();
    montar(
      [
        conta(1, "Seguro Auto (1/3)", "ok", { parcela: { atual: 1, total: 3 } }),
        conta(2, "Empréstimo (2/2)", "ok", { parcela: { atual: 2, total: 2 } }),
      ],
      { onDefinirParcela },
    );

    expect(screen.getByText("1/3")).toBeInTheDocument();
    expect(screen.getByText("2/2 · última")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Avançar parcela de Seguro Auto (1/3)" }));
    expect(onDefinirParcela).toHaveBeenCalledWith(expect.objectContaining({ linha: 1 }), { atual: 2, total: 3 });

    const avancarUltima = screen.getByRole("button", { name: "Avançar parcela de Empréstimo (2/2)" });
    expect(avancarUltima).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(avancarUltima);
    expect(onDefinirParcela).toHaveBeenCalledTimes(1);
  });

  it("edição inline sincroniza X/Y no texto, salva com Enter e Esc devolve foco ao lápis", async () => {
    const user = userEvent.setup();
    const onEditar = vi.fn().mockResolvedValue(true);
    montar(
      [
        conta(1, "Seguro Auto (1/3)", "ok", {
          textoEditavel: "Seguro Auto (1/3) - 320,00",
          parcela: { atual: 1, total: 3 },
        }),
      ],
      { onEditar },
    );

    const btnEditar = screen.getByRole("button", { name: "Editar Seguro Auto (1/3)" });
    await user.click(btnEditar);

    const campoTexto = screen.getByRole("textbox", { name: "Texto da conta" }) as HTMLInputElement;
    expect(campoTexto).toHaveFocus();
    expect(campoTexto).toHaveValue("Seguro Auto (1/3) - 320,00");

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox", { name: "Texto da conta" })).not.toBeInTheDocument();
    expect(btnEditar).toHaveFocus();

    await user.click(btnEditar);
    const campoAtual = screen.getByRole("spinbutton", { name: "Parcela atual" });
    await user.clear(campoAtual);
    await user.type(campoAtual, "2");
    expect(screen.getByRole("textbox", { name: "Texto da conta" })).toHaveValue("Seguro Auto (2/3) - 320,00");

    await user.keyboard("{Enter}");
    expect(onEditar).toHaveBeenCalledWith(expect.objectContaining({ linha: 1 }), "Seguro Auto (2/3) - 320,00");
  });

  it("B-EX-4: editar (X/Y) em 'Texto da conta' sincroniza campos de parcela e valida X > Y, Y < 2 e Y > 99", async () => {
    const user = userEvent.setup();
    const onEditar = vi.fn().mockResolvedValue(true);
    montar(
      [
        conta(1, "Seguro Auto (1/3)", "ok", {
          textoEditavel: "Seguro Auto (1/3) - 320,00",
          parcela: { atual: 1, total: 3 },
        }),
      ],
      { onEditar },
    );

    await user.click(screen.getByRole("button", { name: "Editar Seguro Auto (1/3)" }));
    const campoTexto = screen.getByRole("textbox", { name: "Texto da conta" });
    const campoAtual = screen.getByRole("spinbutton", { name: "Parcela atual" });
    const campoTotal = screen.getByRole("spinbutton", { name: "Total de parcelas" });

    await user.clear(campoTexto);
    await user.type(campoTexto, "Seguro Auto (2/5) - 320,00");
    expect(campoAtual).toHaveValue(2);
    expect(campoTotal).toHaveValue(5);

    // Apagar (2/5) do texto limpa os campos de parcela
    await user.clear(campoTexto);
    await user.type(campoTexto, "Seguro Auto - 320,00");
    expect(campoAtual).toHaveValue(null);
    expect(campoTotal).toHaveValue(null);

    // Casos inválidos digitados diretamente no texto: X > Y, Y < 2, Y > 99
    for (const textoInvalido of [
      "Seguro Auto (4/3) - 320,00",
      "Seguro Auto (1/1) - 320,00",
      "Seguro Auto (1/100) - 320,00",
    ]) {
      await user.clear(campoTexto);
      await user.type(campoTexto, textoInvalido);
      await user.click(screen.getByRole("button", { name: "Salvar" }));
      expect(screen.getByRole("alert")).toHaveTextContent(/Parcela inválida/);
      expect(onEditar).not.toHaveBeenCalled();
    }
  });

  it("B-EX-3: mudança de competência em ColunasAnotacoes fecha edição inline aberta", async () => {
    const user = userEvent.setup();
    const itemOut = conta(1, "Luz", "falta", { textoEditavel: "Luz 100,00" });
    const itemSet = conta(1, "Luz Set", "falta", { textoEditavel: "Luz Set 90,00" });
    const onMover = vi.fn();
    const onRemover = vi.fn();
    const onEditar = vi.fn().mockResolvedValue(true);

    const { rerender } = render(
      <ColunasAnotacoes
        doc={{ competencia: { ano: 2026, mes: "OUT" }, itens: [itemOut], ordemLeitura: [0], livre: "", pendentes: 1 }}
        linhaEmVoo={null}
        onMover={onMover}
        onRemover={onRemover}
        onEditar={onEditar}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Editar Luz" }));
    expect(screen.getByRole("textbox", { name: "Texto da conta" })).toBeInTheDocument();

    rerender(
      <ColunasAnotacoes
        doc={{ competencia: { ano: 2026, mes: "SET" }, itens: [itemSet], ordemLeitura: [0], livre: "", pendentes: 1 }}
        linhaEmVoo={null}
        onMover={onMover}
        onRemover={onRemover}
        onEditar={onEditar}
      />,
    );

    expect(screen.queryByRole("textbox", { name: "Texto da conta" })).not.toBeInTheDocument();
  });

  it("ColunasAnotacoes é envolvido em React.memo", () => {
    expect((ColunasAnotacoes as unknown as { $$typeof?: symbol }).$$typeof).toBe(Symbol.for("react.memo"));
  });
});
