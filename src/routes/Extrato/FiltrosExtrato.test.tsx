import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BotaoFiltrosExtrato, ChipsFiltrosExtrato } from "./FiltrosExtrato";
import { FILTRO_VAZIO, type FiltroExtrato } from "./regrasFiltroExtrato";

beforeEach(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function Ambiente(props: {
  filtroInicial?: FiltroExtrato;
  categorias?: string[];
  hoje?: Date;
  anoAtual?: string;
  mesAtual?: string;
}) {
  const [filtro, setFiltro] = useState<FiltroExtrato>(props.filtroInicial ?? FILTRO_VAZIO);
  return (
    <div className="flex flex-col gap-1 w-full">
      <ChipsFiltrosExtrato
        filtro={filtro}
        aoMudar={setFiltro}
        exibidas={3}
        total={8}
      />
      <div className="flex justify-end">
        <BotaoFiltrosExtrato
          filtro={filtro}
          aoMudar={setFiltro}
          exibidas={3}
          total={8}
          categorias={props.categorias ?? ["Moradia", "Serviços"]}
          hoje={props.hoje ?? new Date(2026, 9, 25)}
          anoAtual={props.anoAtual ?? "2026"}
          mesAtual={props.mesAtual ?? "OUT"}
        />
      </div>
    </div>
  );
}

describe("FiltrosExtrato", () => {
  it("inicia com botão de funil e sem chips visíveis quando não há filtro", () => {
    render(<Ambiente />);
    const botao = screen.getByRole("button", { name: "Filtrar contas" });
    expect(botao).toBeTruthy();
    expect(botao.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByLabelText("Filtros ativos")).toBeNull();
  });

  it("abre o popover ao clicar no botão de funil e foca o campo de busca", () => {
    render(<Ambiente />);
    const botao = screen.getByRole("button", { name: "Filtrar contas" });
    fireEvent.click(botao);

    expect(botao.getAttribute("aria-expanded")).toBe("true");
    const busca = screen.getByLabelText("Buscar conta");
    expect(busca).toBeTruthy();
    expect(document.activeElement).toBe(busca);
  });

  it("ao pressionar Enter no campo de busca não envia nada", () => {
    render(<Ambiente />);
    fireEvent.click(screen.getByRole("button", { name: "Filtrar contas" }));
    const busca = screen.getByLabelText("Buscar conta");

    const evento = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    const preveniu = !busca.dispatchEvent(evento);
    expect(preveniu).toBe(true);
  });

  it("fecha o popover com Esc e devolve o foco ao botão de filtro", () => {
    render(<Ambiente />);
    const botao = screen.getByRole("button", { name: "Filtrar contas" });
    fireEvent.click(botao);

    const busca = screen.getByLabelText("Buscar conta");
    fireEvent.keyDown(busca, { key: "Escape", code: "Escape" });

    expect(botao.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(botao);
  });

  it("nenhum rótulo no painel nem nos chips usa truncate, text-ellipsis ou overflow-hidden", () => {
    const filtroAtivoComTudo: FiltroExtrato = {
      ordem: "valor-maior",
      pagoDe: "2026-10-01",
      pagoAte: "2026-10-31",
      busca: "padaria",
      situacao: "pendentes",
      categoria: "Moradia",
    };

    const { container } = render(<Ambiente filtroInicial={filtroAtivoComTudo} />);
    fireEvent.click(screen.getByRole("button", { name: "Filtrar contas" }));

    const elementosComTexto = container.querySelectorAll("span, label, p, button");
    elementosComTexto.forEach((el) => {
      const cls = el.className || "";
      expect(cls).not.toMatch(/\btruncate\b/);
      expect(cls).not.toMatch(/\btext-ellipsis\b/);
      expect(cls).not.toMatch(/\boverflow-hidden\b/);
    });
  });

  it("atalho 'Últimos 7 dias' preenche o intervalo de pagamento", () => {
    render(<Ambiente hoje={new Date(2026, 9, 25)} />);
    fireEvent.click(screen.getByRole("button", { name: "Filtrar contas" }));

    fireEvent.click(screen.getByRole("button", { name: "Últimos 7 dias" }));
    const campoDe = screen.getByLabelText("Pago de") as HTMLInputElement;
    const campoAte = screen.getByLabelText("Pago até") as HTMLInputElement;

    expect(campoDe.value).toBe("2026-10-19");
    expect(campoAte.value).toBe("2026-10-25");
  });

  it("atalho 'Este mês' preenche do primeiro ao último dia do mês exibido", () => {
    render(<Ambiente anoAtual="2026" mesAtual="OUT" />);
    fireEvent.click(screen.getByRole("button", { name: "Filtrar contas" }));

    fireEvent.click(screen.getByRole("button", { name: "Este mês" }));
    const campoDe = screen.getByLabelText("Pago de") as HTMLInputElement;
    const campoAte = screen.getByLabelText("Pago até") as HTMLInputElement;

    expect(campoDe.value).toBe("2026-10-01");
    expect(campoAte.value).toBe("2026-10-31");
  });

  it("selecionar situação altera o filtro para pendentes e exibe o chip", () => {
    render(<Ambiente />);
    fireEvent.click(screen.getByRole("button", { name: "Filtrar contas" }));

    fireEvent.click(screen.getByRole("radio", { name: "Pendentes" }));
    expect(screen.getByText("Situação: Pendentes")).toBeTruthy();
  });

  it("remover chip desfaz apenas o filtro correspondente", () => {
    const filtroComDois: FiltroExtrato = {
      ...FILTRO_VAZIO,
      busca: "padaria",
      situacao: "pendentes",
    };
    render(<Ambiente filtroInicial={filtroComDois} />);

    expect(screen.getByText('Busca: "padaria"')).toBeTruthy();
    expect(screen.getByText("Situação: Pendentes")).toBeTruthy();

    const botaoRemoverBusca = screen.getByRole("button", { name: 'Remover filtro Busca: "padaria"' });
    fireEvent.click(botaoRemoverBusca);

    expect(screen.queryByText('Busca: "padaria"')).toBeNull();
    expect(screen.getByText("Situação: Pendentes")).toBeTruthy();
  });

  it("botão Limpar tudo restaura todos os filtros para o padrão", () => {
    const filtroAtivoComTudo: FiltroExtrato = {
      ordem: "valor-maior",
      pagoDe: "2026-10-01",
      pagoAte: "2026-10-31",
      busca: "padaria",
      situacao: "pendentes",
      categoria: "Moradia",
    };
    render(<Ambiente filtroInicial={filtroAtivoComTudo} />);

    const botoesLimpar = screen.getAllByRole("button", { name: "Limpar tudo" });
    fireEvent.click(botoesLimpar[0]);

    expect(screen.queryByLabelText("Filtros ativos")).toBeNull();
    const botaoFunil = screen.getByRole("button", { name: "Filtrar contas" });
    expect(botaoFunil.querySelector(".bg-cta")).toBeNull();
  });

  // [REGRESSAO] o seletor mostrava o valor interno "__todas__" no lugar do rótulo.
  it("o seletor de categoria sem filtro mostra «Todas», nunca o valor interno", () => {
    render(<Ambiente />);
    fireEvent.click(screen.getByRole("button", { name: "Filtrar contas" }));
    const seletor = screen.getByLabelText("Filtrar por categoria");
    expect(seletor.textContent).toContain("Todas");
    expect(seletor.textContent).not.toContain("__todas__");
  });

  it("não exporta mais o wrapper FiltrosExtrato", async () => {
    const mod = await import("./FiltrosExtrato");
    expect((mod as Record<string, unknown>).FiltrosExtrato).toBeUndefined();
  });

  it("remover o último chip pelo teclado leva o foco a «Filtrar contas»", async () => {
    const user = userEvent.setup();
    const filtroComUm: FiltroExtrato = {
      ...FILTRO_VAZIO,
      situacao: "pendentes",
    };
    render(<Ambiente filtroInicial={filtroComUm} />);

    const botaoRemover = screen.getByRole("button", { name: "Remover filtro Situação: Pendentes" });
    await user.click(botaoRemover);

    const botaoFunil = screen.getByRole("button", { name: "Filtrar contas" });
    await waitFor(() => expect(botaoFunil).toHaveFocus());
  });

  it("«Limpar tudo» do painel nunca fica disabled", async () => {
    render(<Ambiente />);
    fireEvent.click(screen.getByRole("button", { name: "Filtrar contas" }));

    const limpar = screen.getByRole("button", { name: "Limpar tudo" });
    expect(limpar).not.toBeDisabled();
    expect(limpar).toHaveAttribute("aria-disabled", "true");
  });

  it("→ em Situação marca e foca a opção seguinte", async () => {
    const user = userEvent.setup();
    render(<Ambiente />);
    await user.click(screen.getByRole("button", { name: "Filtrar contas" }));

    const todas = screen.getByRole("radio", { name: "Todas" });
    const pagas = screen.getByRole("radio", { name: "Pagas" });
    expect(todas).toHaveAttribute("aria-checked", "true");

    todas.focus();
    await user.keyboard("{ArrowRight}");

    expect(pagas).toHaveAttribute("aria-checked", "true");
    expect(pagas).toHaveFocus();
  });

  it("Situação é uma parada de Tab só", async () => {
    const user = userEvent.setup();
    render(<Ambiente />);
    await user.click(screen.getByRole("button", { name: "Filtrar contas" }));

    const radios = screen.getAllByRole("radio");
    expect(radios.filter((r) => r.getAttribute("tabindex") === "0")).toHaveLength(1);
    expect(radios.filter((r) => r.getAttribute("tabindex") === "-1")).toHaveLength(3);

    const marcado = radios.find((r) => r.getAttribute("aria-checked") === "true")!;
    marcado.focus();
    await user.tab();

    expect(radios).not.toContain(document.activeElement);
  });

  it("com o painel aberto só uma região de status diz quantas contas aparecem", () => {
    const filtroComUm: FiltroExtrato = {
      ...FILTRO_VAZIO,
      situacao: "pendentes",
    };
    render(<Ambiente filtroInicial={filtroComUm} />);
    fireEvent.click(screen.getByRole("button", { name: "Filtrar contas" }));

    const statusDeContas = screen
      .getAllByRole("status")
      .filter((el) => /\d+\s+de\s+\d+/.test(el.textContent ?? ""));
    expect(statusDeContas).toHaveLength(1);
  });

  it("a região de status existe antes do 1º filtro e é a mesma depois", () => {
    render(<Ambiente />);
    const statusAntes = screen.getAllByRole("status");
    expect(statusAntes).toHaveLength(1);
    const noStatus = statusAntes[0];
    expect(noStatus.textContent).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "Filtrar contas" }));
    fireEvent.click(screen.getByRole("radio", { name: "Pendentes" }));

    const statusDepois = screen.getAllByRole("status");
    expect(statusDepois).toHaveLength(1);
    expect(statusDepois[0]).toBe(noStatus);
    expect(noStatus.textContent).toMatch(/\d+\s+de\s+\d+/);
  });

  it("PopoverContent tem altura máxima e rolagem vertical contida com corte horizontal", () => {
    render(<Ambiente />);
    fireEvent.click(screen.getByRole("button", { name: "Filtrar contas" }));
    const conteudo = document.querySelector('[data-slot="popover-content"]');
    expect(conteudo).toHaveClass("max-h-[85vh]", "overflow-y-auto", "overflow-x-clip");
  });

  it("com Select de categoria aberto, 1º Esc fecha apenas o Select e 2º Esc fecha o Popover", async () => {
    const user = userEvent.setup();
    render(<Ambiente />);
    const botao = screen.getByRole("button", { name: "Filtrar contas" });
    await user.click(botao);
    expect(botao).toHaveAttribute("aria-expanded", "true");

    const triggerCategoria = screen.getByRole("combobox", { name: "Filtrar por categoria" });
    await user.click(triggerCategoria);
    expect(await screen.findByRole("listbox")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(botao).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText("Buscar conta")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(botao).toHaveAttribute("aria-expanded", "false"));
    expect(document.activeElement).toBe(botao);
  });

  it("com Select de ordenação aberto, 1º Esc fecha apenas o Select e 2º Esc fecha o Popover", async () => {
    const user = userEvent.setup();
    render(<Ambiente />);
    const botao = screen.getByRole("button", { name: "Filtrar contas" });
    await user.click(botao);

    const triggerOrdem = screen.getByRole("combobox", { name: "Ordenar contas" });
    await user.click(triggerOrdem);
    expect(await screen.findByRole("listbox")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(botao).toHaveAttribute("aria-expanded", "true");

    await user.keyboard("{Escape}");
    await waitFor(() => expect(botao).toHaveAttribute("aria-expanded", "false"));
    expect(document.activeElement).toBe(botao);
  });

  it("após fechar o Select escolhendo um item, o próximo Esc fecha o Popover de primeira", async () => {
    const user = userEvent.setup();
    render(<Ambiente />);
    const botao = screen.getByRole("button", { name: "Filtrar contas" });
    await user.click(botao);

    const triggerCategoria = screen.getByRole("combobox", { name: "Filtrar por categoria" });
    await user.click(triggerCategoria);
    const opcaoMoradia = await screen.findByRole("option", { name: "Moradia" });
    await user.click(opcaoMoradia);
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());

    await user.keyboard("{Escape}");
    await waitFor(() => expect(botao).toHaveAttribute("aria-expanded", "false"));
    expect(document.activeElement).toBe(botao);
  });

  it("com Select aberto e evento Escape disparado no document/trigger, 1º Esc fecha só o Select e 2º Esc fecha o Popover", async () => {
    render(<Ambiente />);
    const botao = screen.getByRole("button", { name: "Filtrar contas" });
    fireEvent.click(botao);

    const triggerCategoria = screen.getByRole("combobox", { name: "Filtrar por categoria" });
    fireEvent.click(triggerCategoria);
    expect(await screen.findByRole("listbox")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(botao).toHaveAttribute("aria-expanded", "true");

    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(botao).toHaveAttribute("aria-expanded", "false"));
  });

  // [REGRESSAO B2-EX-2] rótulo de busca contém aspas duplas ("luz") e quebrava querySelector sem CSS.escape.
  it("remover chip adjacente com busca ativa foca o chip de busca sem SyntaxError", async () => {
    const user = userEvent.setup();
    const filtroComBuscaESituacao: FiltroExtrato = {
      ...FILTRO_VAZIO,
      busca: "luz",
      situacao: "pagas",
    };
    render(<Ambiente filtroInicial={filtroComBuscaESituacao} />);

    const removerSituacao = screen.getByRole("button", { name: "Remover filtro Situação: Pagas" });
    await user.click(removerSituacao);

    const removerBusca = screen.getByRole("button", { name: 'Remover filtro Busca: "luz"' });
    await waitFor(() => expect(removerBusca).toHaveFocus());
  });

  // INT-EX-: aria-controls ligado ao PopoverContent quando aberto
  it("INT-EX-P8: PopoverTrigger define aria-controls apontando para o painel apenas quando aberto", () => {
    render(<Ambiente />);
    const botao = screen.getByRole("button", { name: "Filtrar contas" });
    expect(botao).not.toHaveAttribute("aria-controls");

    fireEvent.click(botao);
    const painel = document.querySelector('[data-slot="popover-content"]') as HTMLElement;
    expect(painel).toBeTruthy();
    expect(painel.id).toBeTruthy();
    expect(botao).toHaveAttribute("aria-controls", painel.id);
  });
});
