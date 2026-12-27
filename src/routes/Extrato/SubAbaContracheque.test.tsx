import { QueryClientProvider } from "@tanstack/react-query";
import { act, configure, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { definirOculto, MASCARA_OCULTA } from "@/lib/privacidade";
import { criarQueryClient } from "@/lib/queryClient";
import type { ContrachequeDoAnoDto, MesDoContrachequeDto } from "@/types/renda";

configure({ asyncUtilTimeout: 5_000 });

const invokeCommandMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

import { SubAbaContracheque } from "./SubAbaContracheque";

/** Mês fictício que fecha: bruto 10.000,00 − descontos 3.000,00 = líquido 7.000,00. */
function mes(numero: string, mudancas: Partial<MesDoContrachequeDto> = {}): MesDoContrachequeDto {
  return {
    mes: numero,
    brutoCentavos: 1_000_000,
    descontosCentavos: 300_000,
    liquidoCentavos: 700_000,
    saudeCentavos: 40_000,
    emprestimoCentavos: 60_000,
    previdenciaCentavos: 100_000,
    impostoCentavos: 100_000,
    outrosCentavos: 0,
    rubricas: [
      { nome: "IRRF", categoria: "imposto", valorCentavos: 100_000 },
      { nome: "PLANO DE SAUDE", categoria: "saude", valorCentavos: 40_000 },
    ],
    ...mudancas,
  };
}

function cenario(dto: ContrachequeDoAnoDto) {
  invokeCommandMock.mockImplementation((cmd: string) =>
    cmd === "contracheque_do_ano" ? Promise.resolve(dto) : Promise.resolve(null),
  );
}

const DOIS_MESES: ContrachequeDoAnoDto = { meses: [mes("01"), mes("02")], mesesFora: [{ mes: "03", motivo: "sem_leitura" }] };

function montar(ano: string | null = "2026", aoIrParaContas = vi.fn()) {
  const cliente = criarQueryClient();
  const embrulhar = (a: string | null) => (
    <QueryClientProvider client={cliente}>
      <SubAbaContracheque ano={a ?? undefined} aoIrParaContas={aoIrParaContas} />
    </QueryClientProvider>
  );
  const resultado = render(embrulhar(ano));
  return { ...resultado, cliente, aoIrParaContas, rerenderComAno: (a: string | null) => resultado.rerender(embrulhar(a)) };
}

describe("SubAbaContracheque", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    act(() => definirOculto(false));
  });
  afterEach(() => {
    act(() => definirOculto(false));
  });

  it("avisa que está carregando e depois mostra o líquido do ano e quanto ele é do bruto", async () => {
    cenario(DOIS_MESES);
    montar();

    expect(screen.getByText("Carregando o contracheque…")).toBeTruthy();

    const heroi = await screen.findByLabelText("Líquido recebido");
    expect(heroi.textContent).toMatch(/14\.000,00/);
    expect(screen.getByText(/70% do bruto de R\$\s*20\.000,00/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Contracheque de pagamento de 2026" })).toBeTruthy();
  });

  it("o número grande arredonda a parte real do bruto, sem o ajuste da lista", async () => {
    cenario({
      meses: [
        mes("01", {
          brutoCentavos: 10_000,
          descontosCentavos: 2_160,
          liquidoCentavos: 7_840,
          impostoCentavos: 720,
          previdenciaCentavos: 720,
          saudeCentavos: 720,
          emprestimoCentavos: 0,
          outrosCentavos: 0,
          rubricas: [],
        }),
      ],
      mesesFora: [],
    });
    montar();
    expect(await screen.findByText(/^78% do bruto de/)).toBeInTheDocument();
  });

  it("mostra erro em alerta quando o Rust falha", async () => {
    invokeCommandMock.mockRejectedValue({ codigo: "contracheque_ano_invalido", mensagem: "x" });
    montar();

    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toContain("Não consegui carregar o contracheque.");
    const botaoTentar = within(alerta).getByRole("button", { name: "Tentar de novo" });
    cenario(DOIS_MESES);
    await userEvent.click(botaoTentar);

    const heroi = await screen.findByLabelText("Líquido recebido");
    expect(heroi.textContent).toMatch(/14\.000,00/);
  });

  it("nova consulta que falha mantém os valores e avisa com Tentar de novo", async () => {
    cenario(DOIS_MESES);
    const { cliente } = montar();

    const heroi = await screen.findByLabelText("Líquido recebido");
    expect(heroi.textContent).toMatch(/14\.000,00/);

    invokeCommandMock.mockRejectedValue({ codigo: "contracheque_falhou", mensagem: "x" });
    await act(() => cliente.invalidateQueries({ queryKey: ["renda", "contracheque"] }));

    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toContain("Não consegui atualizar o contracheque. Os valores abaixo são da última leitura.");
    expect(within(alerta).getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
    expect(screen.getByLabelText("Líquido recebido")).toBeInTheDocument();
  });

  it("lista as linhas na ordem fixa com valor e percentual, e só o líquido não é botão", async () => {
    cenario(DOIS_MESES);
    montar();

    const lista = await screen.findByRole("list", { name: "Pedaços do contracheque" });
    const linhas = within(lista).getAllByRole("listitem");
    expect(linhas.map((l) => l.textContent)).toEqual([
      expect.stringMatching(/^Líquido.*14\.000,00.*70%$/),
      expect.stringMatching(/^Imposto de renda.*2\.000,00.*10%$/),
      expect.stringMatching(/^Previdência.*2\.000,00.*10%$/),
      expect.stringMatching(/^Saúde.*800,00.*4%$/),
      expect.stringMatching(/^Empréstimos.*1\.200,00.*6%$/),
    ]);
    expect(within(lista).queryByRole("button", { name: /^Líquido/ })).toBeNull();
    expect(within(lista).getByRole("button", { name: /^Imposto de renda/ }).getAttribute("aria-expanded")).toBe("false");
  });

  it("só com teclado: Enter abre as rubricas do pedaço e Esc fecha devolvendo o foco à linha", async () => {
    cenario(DOIS_MESES);
    const user = userEvent.setup();
    montar();

    const linha = await screen.findByRole("button", { name: /^Imposto de renda/ });
    while (document.activeElement !== linha) {
      await user.tab();
      if (document.activeElement === document.body) throw new Error("a linha não recebeu foco pelo Tab");
    }

    await user.keyboard("{Enter}");
    expect(linha.getAttribute("aria-expanded")).toBe("true");
    const painel = document.getElementById(linha.getAttribute("aria-controls") ?? "");
    expect(painel).not.toBeNull();
    expect(painel?.textContent).toMatch(/Rubricas de Imposto de renda · 2026/);
    expect(painel?.textContent).toMatch(/IRRF · 2 meses/);
    expect(painel?.textContent).toMatch(/2\.000,00/);
    expect(painel?.textContent).not.toMatch(/PLANO DE SAUDE/);

    await user.keyboard("{Escape}");
    expect(linha.getAttribute("aria-expanded")).toBe("false");
    expect(painel?.textContent).toBe("");
    expect(document.activeElement).toBe(linha);
  });

  it("abrir outra linha fecha a anterior", async () => {
    cenario(DOIS_MESES);
    const user = userEvent.setup();
    montar();

    const imposto = await screen.findByRole("button", { name: /^Imposto de renda/ });
    const saude = screen.getByRole("button", { name: /^Saúde/ });
    await user.click(imposto);
    await user.click(saude);

    expect(imposto.getAttribute("aria-expanded")).toBe("false");
    expect(saude.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/PLANO DE SAUDE · 2 meses/)).toBeTruthy();
    expect(screen.queryByText(/IRRF · 2 meses/)).toBeNull();
  });

  it("a barra é só visual (aria-hidden) e o texto das linhas diz tudo", async () => {
    cenario(DOIS_MESES);
    const { container } = montar();
    await screen.findByLabelText("Líquido recebido");

    const barra = container.querySelector("[data-barra-contracheque]");
    expect(barra?.getAttribute("aria-hidden")).toBe("true");
    expect(barra?.querySelectorAll("[data-pedaco]").length).toBe(5);
  });

  it("avisa a cobertura contando só meses com contracheque guardado", async () => {
    cenario(DOIS_MESES);
    montar();

    const aviso = await screen.findByText(/meses lidos/);
    expect(aviso.textContent).toBe(
      "2 de 3 meses lidos. Sem leitura: mar. Em Contas, use ⋯ → Ler valores dos PDFs de novo.",
    );
  });

  it("decisão D-BIL-6 de 12/11/2026: o período é uma faixa de/até, sem «Escolher meses» nem botões de mês", async () => {
    cenario(DOIS_MESES);
    montar();
    await screen.findByLabelText("Líquido recebido");

    const grupo = screen.getByRole("group", { name: "Período do contracheque" });
    expect(grupo).toBeInTheDocument();
    expect(grupo).toHaveTextContent(/Período.*até.*de 2026/);

    const de = screen.getByRole("combobox", { name: "Do mês" });
    const ate = screen.getByRole("combobox", { name: "Até o mês" });
    expect(de).toHaveValue("01");
    expect(ate).toHaveValue("12");
    expect(within(de).getAllByRole("option")).toHaveLength(12);
    expect(within(ate).getAllByRole("option")).toHaveLength(12);

    expect(screen.queryByRole("radio", { name: "Escolher meses" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Janeiro" })).toBeNull();
  });

  it("a faixa soma só os meses lidos dentro dela", async () => {
    cenario(DOIS_MESES);
    const user = userEvent.setup();
    montar();
    await screen.findByLabelText("Líquido recebido");

    await user.selectOptions(screen.getByRole("combobox", { name: "Do mês" }), "02");
    expect(screen.getByLabelText("Líquido recebido").textContent).toMatch(/7\.000,00/);
    expect(screen.getByText(/70% do bruto de R\$\s*10\.000,00/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /^Imposto de renda/ }));
    expect(screen.getByText("Rubricas de Imposto de renda · 1 mês de 2026")).toBeTruthy();

    await user.selectOptions(screen.getByRole("combobox", { name: "Do mês" }), "03");
    expect(screen.getByText("Nenhum contracheque lido nesse período.")).toBeTruthy();

    await user.selectOptions(screen.getByRole("combobox", { name: "Do mês" }), "01");
    expect(screen.getByLabelText("Líquido recebido").textContent).toMatch(/14\.000,00/);
  });

  it("«De» depois de «Até» leva o «Até» junto, e vice-versa", async () => {
    cenario(DOIS_MESES);
    const user = userEvent.setup();
    montar();
    await screen.findByLabelText("Líquido recebido");

    await user.selectOptions(screen.getByRole("combobox", { name: "Até o mês" }), "01");
    await user.selectOptions(screen.getByRole("combobox", { name: "Do mês" }), "02");
    expect(screen.getByRole("combobox", { name: "Até o mês" })).toHaveValue("02");
    expect(screen.getByLabelText("Líquido recebido").textContent).toMatch(/7\.000,00/);

    await user.selectOptions(screen.getByRole("combobox", { name: "Até o mês" }), "01");
    expect(screen.getByRole("combobox", { name: "Do mês" })).toHaveValue("01");
  });

  it("a lista de rubricas de um pedaço que sumiu não reabre sozinha quando ele volta", async () => {
    const semSaudeEmFevereiro = mes("02", {
      saudeCentavos: 0,
      descontosCentavos: 495_050,
      liquidoCentavos: 704_950,
      rubricas: [{ nome: "IRRF", categoria: "imposto", valorCentavos: 100_000 }],
    });
    cenario({ meses: [mes("01"), semSaudeEmFevereiro], mesesFora: [] });
    const user = userEvent.setup();
    montar();
    await screen.findByLabelText("Líquido recebido");

    await user.click(screen.getByRole("button", { name: /^Saúde/ }));
    expect(screen.getByText(/^Rubricas de Saúde/)).toBeTruthy();

    await user.selectOptions(screen.getByRole("combobox", { name: "Do mês" }), "02");
    expect(screen.queryByRole("button", { name: /^Saúde/ })).toBeNull();

    await user.selectOptions(screen.getByRole("combobox", { name: "Do mês" }), "01");
    expect(screen.getByRole("button", { name: /^Saúde/ })).toBeTruthy();
    expect(screen.queryByText(/^Rubricas de Saúde/)).toBeNull();
  });

  it("sem nenhum mês lido mostra o vazio com uma ação direta para Contas", async () => {
    cenario({ meses: [], mesesFora: [] });
    const user = userEvent.setup();
    const { aoIrParaContas } = montar();

    expect(await screen.findByText(/^Nenhum contracheque de pagamento lido em 2026\./)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Ir para Contas" }));
    expect(aoIrParaContas).toHaveBeenCalledTimes(1);
  });

  it("com a privacidade ligada nenhum valor aparece, nem no herói nem nas linhas nem nas rubricas", async () => {
    cenario(DOIS_MESES);
    const user = userEvent.setup();
    act(() => definirOculto(true));
    const { container } = montar();

    await screen.findByLabelText("Líquido recebido");
    await user.click(screen.getByRole("button", { name: /^Imposto de renda/ }));

    expect(container.textContent).toContain(MASCARA_OCULTA);
    expect(container.textContent).not.toMatch(/\d\.\d{3},\d{2}/);
    expect(container.textContent).not.toMatch(/\d+,\d{2}/);
  });

  it("com a privacidade ligada nem percentual nem largura da barra revelam a proporção", async () => {
    cenario(DOIS_MESES);
    act(() => definirOculto(true));
    const { container } = montar();

    await screen.findByLabelText("Líquido recebido");

    expect(container.textContent).not.toMatch(/\d+\s?%/);

    const pedacos = container.querySelectorAll<HTMLElement>("[data-pedaco]");
    expect(pedacos.length).toBeGreaterThan(1);
    const larguras = Array.from(pedacos).map((el) => el.style.width);
    expect(new Set(larguras).size).toBe(1);
  });

  it("trocar o ano refaz a consulta, fecha a lista aberta e anuncia o novo ano", async () => {
    cenario(DOIS_MESES);
    const user = userEvent.setup();
    const { rerenderComAno } = montar("2026");
    await user.click(await screen.findByRole("button", { name: /^Imposto de renda/ }));

    rerenderComAno("2025");

    expect(await screen.findByRole("heading", { name: "Contracheque de pagamento de 2025" })).toBeTruthy();
    expect(invokeCommandMock).toHaveBeenCalledWith("contracheque_do_ano", { ano: "2025" });
    expect(screen.getByText("Contracheque de pagamento de 2025", { selector: "p" }).getAttribute("role")).toBe("status");
    const linha = await screen.findByRole("button", { name: /^Imposto de renda/ });
    expect(linha.getAttribute("aria-expanded")).toBe("false");
  });

  it("trocar o ano volta a faixa para Jan a Dez", async () => {
    cenario(DOIS_MESES);
    const user = userEvent.setup();
    const { rerenderComAno } = montar("2026");
    await screen.findByLabelText("Líquido recebido");
    await user.selectOptions(screen.getByRole("combobox", { name: "Do mês" }), "02");

    rerenderComAno("2025");

    expect(await screen.findByRole("combobox", { name: "Do mês" })).toHaveValue("01");
    expect(screen.getByRole("combobox", { name: "Até o mês" })).toHaveValue("12");
  });

  it("os selects de período usam border-field-border para contraste WCAG 1.4.11", async () => {
    cenario(DOIS_MESES);
    montar();
    const de = await screen.findByRole("combobox", { name: "Do mês" });
    const ate = screen.getByRole("combobox", { name: "Até o mês" });

    expect(de.className).toContain("border-field-border");
    expect(de.className).not.toContain("border-border");
    expect(ate.className).toContain("border-field-border");
    expect(ate.className).not.toContain("border-border");
  });

  it("sem ano disponível diz isso e não consulta o Rust", () => {
    cenario(DOIS_MESES);
    montar(null);

    expect(screen.getByText("Nenhum ano disponível.")).toBeTruthy();
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });

  it("(B-EX-17) com líquido negativo ou zero zera percentual do bruto e largura da barra", async () => {
    cenario({
      meses: [
        mes("01", {
          brutoCentavos: 60_000,
          descontosCentavos: 100_000,
          liquidoCentavos: -50_000,
          impostoCentavos: 100_000,
          saudeCentavos: 0,
          previdenciaCentavos: 0,
          emprestimoCentavos: 0,
          outrosCentavos: 0,
        }),
      ],
      mesesFora: [],
    });
    const { container } = montar();

    await screen.findByLabelText("Líquido recebido");
    expect(screen.getByText(/^0% do bruto de/)).toBeInTheDocument();
    const pedacos = container.querySelectorAll<HTMLElement>("[data-pedaco]");
    expect(Array.from(pedacos).map((el) => el.style.width)).toEqual(["0%", "0%"]);
  });

  it("INT-EX-S7: herói Líquido recebido usa role='group' com aria-label", async () => {
    cenario(DOIS_MESES);
    montar();
    const grupo = await screen.findByRole("group", { name: "Líquido recebido" });
    expect(grupo.textContent).toMatch(/14\.000,00/);
  });

  it("INT-EX-S10: Tentar de novo expõe aria-disabled e aria-busy durante refetch (erro inicial e atualização)", async () => {
    let resolver!: (v: ContrachequeDoAnoDto) => void;
    let modo: "falhar" | "travar" = "falhar";
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd !== "contracheque_do_ano") return Promise.resolve(null);
      if (modo === "falhar") return Promise.reject({ codigo: "contracheque_ano_invalido", mensagem: "x" });
      return new Promise<ContrachequeDoAnoDto>((r) => {
        resolver = r;
      });
    });

    const { unmount } = montar();
    const alertaInicial = await screen.findByRole("alert");
    const btnInicial = within(alertaInicial).getByRole("button", { name: "Tentar de novo" });
    modo = "travar";
    const chamadasAntesInicial = invokeCommandMock.mock.calls.length;
    await userEvent.click(btnInicial);

    await waitFor(() => {
      expect(btnInicial).toHaveAttribute("aria-disabled", "true");
      expect(btnInicial).toHaveAttribute("aria-busy", "true");
    });
    await userEvent.click(btnInicial);
    expect(invokeCommandMock).toHaveBeenCalledTimes(chamadasAntesInicial + 1);

    await act(async () => resolver(DOIS_MESES));
    await screen.findByRole("group", { name: "Líquido recebido" });
    unmount();

    let resolverAtualizacao!: (v: ContrachequeDoAnoDto) => void;
    let modoAtualizacao: "ok" | "falhar" | "travar" = "ok";
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd !== "contracheque_do_ano") return Promise.resolve(null);
      if (modoAtualizacao === "ok") return Promise.resolve(DOIS_MESES);
      if (modoAtualizacao === "falhar") return Promise.reject({ codigo: "contracheque_falhou", mensagem: "x" });
      return new Promise<ContrachequeDoAnoDto>((r) => {
        resolverAtualizacao = r;
      });
    });

    const { cliente } = montar();
    await screen.findByRole("group", { name: "Líquido recebido" });

    modoAtualizacao = "falhar";
    await act(() => cliente.invalidateQueries({ queryKey: ["renda", "contracheque"] }));

    const alertaAtualizacao = await screen.findByRole("alert");
    const btnAtualizacao = within(alertaAtualizacao).getByRole("button", { name: "Tentar de novo" });
    modoAtualizacao = "travar";
    await userEvent.click(btnAtualizacao);

    await waitFor(() => {
      expect(btnAtualizacao).toHaveAttribute("aria-disabled", "true");
      expect(btnAtualizacao).toHaveAttribute("aria-busy", "true");
    });
    await act(async () => resolverAtualizacao(DOIS_MESES));
  });

  it("INT-EX-S10: container role='status' do período vazio nasce montado e recebe a frase quando fica sem leitura", async () => {
    cenario(DOIS_MESES);
    const user = userEvent.setup();
    const { container } = montar();
    await screen.findByRole("group", { name: "Líquido recebido" });

    const statusesAntes = Array.from(container.querySelectorAll('[role="status"]'));
    const statusPeriodo = statusesAntes.find((el) => el.textContent === "");
    expect(statusPeriodo).toBeDefined();

    await user.selectOptions(screen.getByRole("combobox", { name: "Do mês" }), "03");
    expect(statusPeriodo).toHaveTextContent("Nenhum contracheque lido nesse período.");
  });
});
