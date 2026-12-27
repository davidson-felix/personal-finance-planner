import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { definirOculto, MASCARA_OCULTA } from "@/lib/privacidade";
import { Conversor } from "./Conversor";
import { SimulacoesProvider } from "./SimulacoesContext";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeMock }));

beforeEach(() => {
  invokeMock.mockReset();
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
  act(() => definirOculto(false));
});

function renderizar() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <Conversor />
    </QueryClientProvider>,
  );
}

describe("Conversor", () => {
  it("enquanto as cotações não chegam, diz que está buscando", () => {
    invokeMock.mockReturnValue(new Promise(() => {}));
    renderizar();
    expect(screen.getByText("Buscando as cotações do dia…")).toBeInTheDocument();
  });

  it("falha nas cotações mostra alerta e 'Tentar de novo' busca de novo", async () => {
    let tentativas = 0;
    invokeMock.mockImplementation((comando: string) => {
      if (comando !== "conversor_taxas") return Promise.reject(new Error("sem histórico"));
      tentativas += 1;
      return tentativas === 1
        ? Promise.reject(new Error("falha de rede"))
        : Promise.resolve({
            taxas: { USD: { taxaBrlNanos: 5_200_000_000, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" } },
            obtidoEm: "2026-09-28T12:00:00Z",
          });
    });
    renderizar();
    expect(await screen.findByText(/Não foi possível buscar as cotações agora/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(screen.queryByText(/Não foi possível buscar as cotações agora/)).not.toBeInTheDocument());
    expect(tentativas).toBe(2);
  });

  it("valor inválido não fala em centavos de real para moeda estrangeira", async () => {
    invokeMock.mockReturnValue(new Promise(() => {}));
    renderizar();
    fireEvent.change(screen.getByLabelText(/Valor em USD/), { target: { value: "abc" } });
    expect(await screen.findByText("Use só números, com vírgula nas casas decimais (ex.: 1.500,25).")).toBeInTheDocument();
    expect(screen.queryByText(/vírgula nos centavos/)).not.toBeInTheDocument();
  });

  it("moeda sem casas decimais (JPY): confirmar o valor não acrescenta \",00\", e fração digitada fica", async () => {
    invokeMock.mockReturnValue(new Promise(() => {}));
    Element.prototype.scrollIntoView = () => {};
    renderizar();
    fireEvent.click(document.getElementById("conv-de") as HTMLElement);
    fireEvent.click(await screen.findByText("Iene Japonês"));
    const campo = await screen.findByLabelText(/Valor em JPY/);

    fireEvent.change(campo, { target: { value: "5000" } });
    fireEvent.blur(campo);
    expect(campo).toHaveValue("5.000");

    fireEvent.change(campo, { target: { value: "5000,5" } });
    fireEvent.blur(campo);
    expect(campo).toHaveValue("5.000,50");
  });

  it("B22: valor acima de 1 bilhão avisa no campo em vez de converter arredondado", async () => {
    invokeMock.mockReturnValue(new Promise(() => {}));
    renderizar();
    const campo = screen.getByLabelText(/Valor em USD/);

    fireEvent.change(campo, { target: { value: "1.000.000.000,00" } });
    expect(campo).toHaveAttribute("aria-invalid", "false");
    expect(screen.queryByText(/O valor pode ter até/)).not.toBeInTheDocument();

    fireEvent.change(campo, { target: { value: "1.000.000.000,01" } });
    expect(campo).toHaveAttribute("aria-invalid", "true");
    expect(await screen.findByRole("alert")).toHaveTextContent("O valor pode ter até 1.000.000.000,00.");
  });

  it("B-CALC-3: com os valores escondidos o resultado convertido mostra a máscara; «Mostrar valores» devolve o número", async () => {
    invokeMock.mockImplementation((comando: string) => {
      if (comando === "conversor_taxas") {
        return Promise.resolve({
          obtidoEm: "2026-09-30T10:00:00Z",
          taxas: { USD: { taxaBrlNanos: 5_200_000_000, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" } },
        });
      }
      if (comando === "conversor_historico") {
        return Promise.resolve({ moeda: "USD", pontos: [], historicoDesde: null, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" });
      }
      return Promise.reject(new Error(`comando inesperado: ${comando}`));
    });
    renderizar();
    const regiao = await screen.findByRole("region", { name: "Valor em BRL" });
    await within(regiao).findByText(/R\$\s520,00/);

    act(() => definirOculto(true));
    expect(within(regiao).queryByText(/R\$\s520,00/)).toBeNull();
    expect(within(regiao).getByText(MASCARA_OCULTA)).toBeInTheDocument();

    act(() => definirOculto(false));
    expect(within(regiao).getByText(/R\$\s520,00/)).toBeInTheDocument();
  });

  it("B-CALC-4: seletor encontra moedas buscando pelo país e ignorando acentos", async () => {
    invokeMock.mockReturnValue(new Promise(() => {}));
    Element.prototype.scrollIntoView = () => {};
    renderizar();

    fireEvent.click(document.getElementById("conv-de") as HTMLElement);
    const busca = await screen.findByPlaceholderText("Buscar moeda ou país…");
    fireEvent.change(busca, { target: { value: "Portugal" } });
    fireEvent.click(await screen.findByText("Euro"));
    expect(await screen.findByLabelText(/Valor em EUR/)).toBeInTheDocument();

    fireEvent.click(document.getElementById("conv-de") as HTMLElement);
    const busca2 = await screen.findByPlaceholderText("Buscar moeda ou país…");
    fireEvent.change(busca2, { target: { value: "suica" } });
    fireEvent.click(await screen.findByText("Franco Suíço"));
    expect(await screen.findByLabelText(/Valor em CHF/)).toBeInTheDocument();
  });

  // decisão I-CALC-2 de 16/11/2026: abrir o seletor de moeda ou clicar em «Escolher outra moeda» foca a busca e fechar devolve o foco ao gatilho
  it("I-CALC-2: abrir seletor de moeda foca «Buscar moeda ou país», escolher moeda devolve o foco ao botão e «Escolher outra moeda» também foca a busca", async () => {
    invokeMock.mockResolvedValue({
      taxas: { GBP: { taxaBrlNanos: 6_500_000_000, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" } },
      obtidoEm: "2026-09-28T12:00:00Z",
    });
    Element.prototype.scrollIntoView = () => {};
    renderizar();

    const gatilhoDe = document.getElementById("conv-de") as HTMLElement;
    act(() => gatilhoDe.focus());
    fireEvent.click(gatilhoDe);

    const busca = await screen.findByRole("combobox", { name: "Buscar moeda ou país" });
    await waitFor(() => expect(busca).toHaveFocus());

    fireEvent.click(await screen.findByText("Euro"));
    await waitFor(() => expect(gatilhoDe).toHaveFocus());

    const escolherOutra = await screen.findByRole("button", { name: "Escolher outra moeda" });
    act(() => escolherOutra.focus());
    fireEvent.click(escolherOutra);

    const buscaOutra = await screen.findByRole("combobox", { name: "Buscar moeda ou país" });
    await waitFor(() => expect(buscaOutra).toHaveFocus());
  });

  // decisão I-CALC-5 de 16/11/2026: alertas de valor no Conversor oferecem «Ir ao campo» e falta de cotação anuncia role="status"
  it("I-CALC-5: valor inválido ou acima do limite no Conversor oferece «Ir ao campo» e falta de cotação tem role=status", async () => {
    invokeMock.mockResolvedValue({
      taxas: { EUR: { taxaBrlNanos: 6_000_000_000, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" } },
      obtidoEm: "2026-09-28T12:00:00Z",
    });
    renderizar();

    const avisoSemCotacao = await screen.findByText(/sem cotação hoje/);
    expect(avisoSemCotacao).toHaveAttribute("role", "status");

    const campo = screen.getByLabelText(/Valor em USD/);
    fireEvent.change(campo, { target: { value: "abc" } });
    fireEvent.click(await screen.findByRole("button", { name: "Ir ao campo" }));
    expect(campo).toHaveFocus();
  });

  // decisão B-CALC-12 de 18/11/2026: mensagem limpa para erro técnico no Conversor e fallback em imagem de Bandeira
  it("B-CALC-12: erro técnico de rede no Conversor mostra frase amigável sem vazar detalhes internos", async () => {
    invokeMock.mockRejectedValue(new Error("failed to fetch: connect ECONNREFUSED 127.0.0.1:443"));
    renderizar();

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Não foi possível buscar as cotações agora. Confira sua conexão e tente de novo.");
    expect(alerta.textContent).not.toContain("ECONNREFUSED");
    expect(alerta.textContent).not.toContain("failed to fetch");
  });

  it("B-CALC-12: imagem de bandeira que falha no carregamento é ocultada sem quebrar a tela", async () => {
    invokeMock.mockResolvedValue({ taxas: {}, obtidoEm: "2026-09-28T12:00:00Z" });
    renderizar();

    const imgs = document.querySelectorAll("img[src*='/bandeiras/']");
    expect(imgs.length).toBeGreaterThan(0);
    const primeira = imgs[0] as HTMLImageElement;
    fireEvent.error(primeira);
    await waitFor(() => expect(primeira).not.toBeInTheDocument());
  });

  // decisão D-CALC-6 de 18/11/2026: seletores usam border-field-border, h-8 e foco ring-cta/60
  it("D-CALC-6: seletores de moeda e Inverter moedas usam tokens border-field-border, h-8/h-7 e focus-visible:ring-cta/60", async () => {
    invokeMock.mockResolvedValue({ taxas: {}, obtidoEm: "2026-09-28T12:00:00Z" });
    renderizar();

    const de = document.getElementById("conv-de") as HTMLElement;
    const para = document.getElementById("conv-para") as HTMLElement;
    const inverter = screen.getByRole("button", { name: "Inverter moedas" });
    for (const el of [de, para]) {
      expect(el.className).toContain("border-field-border");
      expect(el.className).toContain("h-8");
      expect(el.className).toContain("focus-visible:ring-cta/60");
    }
    expect(inverter.className).toContain("focus-visible:ring-cta/60");
  });

  // decisão D-CALC-10 e D-CALC-11 de 18/11/2026: Bandeira reseta erro ao trocar moeda e seletores incluem moeda no nome acessível
  it("D-CALC-10/D-CALC-11: Bandeira volta a renderizar ao trocar moeda após erro e seletores anunciam rótulo + moeda", async () => {
    invokeMock.mockResolvedValue({ taxas: {}, obtidoEm: "2026-09-28T12:00:00Z" });
    Element.prototype.scrollIntoView = () => {};
    renderizar();

    const de = screen.getByRole("button", { name: /De USD Dólar Americano/ });
    const para = screen.getByRole("button", { name: /Para BRL Real Brasileiro/ });
    expect(de).toHaveAttribute("id", "conv-de");
    expect(para).toHaveAttribute("id", "conv-para");

    const imgUsd = de.querySelector("img[src='/bandeiras/USD.svg']") as HTMLImageElement;
    expect(imgUsd).not.toBeNull();
    fireEvent.error(imgUsd);
    await waitFor(() => expect(de.querySelector("img")).toBeNull());

    fireEvent.click(de);
    fireEvent.click(await screen.findByText("Euro"));
    await waitFor(() => expect(de.querySelector("img[src='/bandeiras/EUR.svg']")).not.toBeNull());
  });

  it("(B-CALC-22) moedas de e para persistem na loja de simulacoes entre trocas de abas", async () => {
    invokeMock.mockResolvedValue({ taxas: {}, obtidoEm: "2026-09-28T12:00:00Z" });
    Element.prototype.scrollIntoView = () => {};

    function AppTeste() {
      const [mostrar, setMostrar] = useState(true);
      return (
        <SimulacoesProvider>
          <button onClick={() => setMostrar((v) => !v)}>Alternar</button>
          {mostrar ? <Conversor /> : <div>Outra aba</div>}
        </SimulacoesProvider>
      );
    }

    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={cliente}>
        <AppTeste />
      </QueryClientProvider>,
    );

    // Inicialmente De USD e Para BRL
    const deInicial = screen.getByRole("button", { name: /De USD/ });
    expect(deInicial).toBeInTheDocument();

    // Troca De para Euro
    fireEvent.click(deInicial);
    fireEvent.click(await screen.findByText("Euro"));
    await waitFor(() => expect(screen.getByRole("button", { name: /De EUR/ })).toBeInTheDocument());

    // Inverte moedas: agora De BRL e Para EUR
    fireEvent.click(screen.getByRole("button", { name: "Inverter moedas" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /De BRL/ })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Para EUR/ })).toBeInTheDocument();
    });

    // Simula navegação para outra aba e retorno
    fireEvent.click(screen.getByRole("button", { name: "Alternar" }));
    expect(screen.getByText("Outra aba")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Alternar" }));

    // Ao remontar, De BRL e Para EUR devem permanecer persistidos na loja
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /De BRL/ })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Para EUR/ })).toBeInTheDocument();
    });
  });

  it("B2-CALC-5: mesma moeda em De e Para sem cotação não repete o código no aviso", async () => {
    invokeMock.mockResolvedValue({
      taxas: { EUR: { taxaBrlNanos: 6_000_000_000, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" } },
      obtidoEm: "2026-09-28T12:00:00Z",
    });
    Element.prototype.scrollIntoView = () => {};
    renderizar();

    fireEvent.click(document.getElementById("conv-para") as HTMLElement);
    const busca = await screen.findByPlaceholderText("Buscar moeda ou país…");
    fireEvent.change(busca, { target: { value: "USD" } });
    fireEvent.click(within(await screen.findByRole("listbox")).getByText("Dólar Americano"));

    const aviso = await screen.findByText(/sem cotação hoje/);
    expect(aviso).toHaveAttribute("role", "status");
    expect(aviso.textContent).toContain("USD sem cotação hoje");
    expect(aviso.textContent).not.toContain("USD e USD");
  });

  it("INT-CALC-T1: composição IME (isComposing / keyCode 229) e repeat em Enter/Escape na busca não selecionam moeda nem fecham o popover", async () => {
    invokeMock.mockReturnValue(new Promise(() => {}));
    Element.prototype.scrollIntoView = () => {};
    renderizar();

    fireEvent.click(document.getElementById("conv-de") as HTMLElement);
    const busca = await screen.findByRole("combobox", { name: "Buscar moeda ou país" });
    await waitFor(() => expect(busca).toHaveFocus());

    fireEvent.keyDown(busca, { key: "Enter", isComposing: true });
    fireEvent.keyDown(busca, { key: "Enter", keyCode: 229 });
    fireEvent.keyDown(busca, { key: "Escape", isComposing: true });
    fireEvent.keyDown(busca, { key: "Enter", repeat: true });
    fireEvent.keyDown(busca, { key: "Escape", repeat: true });

    expect(screen.getByRole("combobox", { name: "Buscar moeda ou país" })).toHaveFocus();
    expect(screen.getByRole("button", { name: /De USD/ })).toBeInTheDocument();
  });

  it("INT-CALC-T2: trava síncrona e isFetching em 'Tentar de novo' evitam IPC duplicado no mesmo tick e expõem aria-busy/aria-disabled", async () => {
    let tentativas = 0;
    let liberar!: (v: unknown) => void;
    invokeMock.mockImplementation((comando: string) => {
      if (comando !== "conversor_taxas") return Promise.reject(new Error("sem histórico"));
      tentativas += 1;
      if (tentativas === 1) return Promise.reject(new Error("falha de rede"));
      return new Promise((r) => {
        liberar = r;
      });
    });

    renderizar();
    const botao = await screen.findByRole("button", { name: "Tentar de novo" });
    expect(tentativas).toBe(1);

    fireEvent.click(botao);
    fireEvent.click(botao);
    expect(tentativas).toBe(2);

    await waitFor(() => expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true"));
    const noStatus = screen.getByRole("status");
    await act(async () => liberar({ taxas: {}, obtidoEm: "2026-09-28T12:00:00Z" }));
    await waitFor(() => expect(noStatus).not.toHaveAttribute("aria-busy", "true"));
  });

  it("INT-CALC-T2b: quando erro ocorre com dado prévio em cache, 'Tentar de novo' mantém aria-disabled e bloco com aria-busy durante refetch", async () => {
    let tentativas = 0;
    let liberar!: (v: unknown) => void;
    invokeMock.mockImplementation((comando: string) => {
      if (comando !== "conversor_taxas") {
        return Promise.resolve({ moeda: "USD", pontos: [], historicoDesde: null, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" });
      }
      tentativas += 1;
      if (tentativas === 1) {
        return Promise.resolve({
          obtidoEm: "2026-09-30T10:00:00Z",
          taxas: { USD: { taxaBrlNanos: 5_200_000_000, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" } },
        });
      }
      if (tentativas === 2) return Promise.reject(new Error("falha de rede"));
      return new Promise((r) => {
        liberar = r;
      });
    });

    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={cliente}>
        <Conversor />
      </QueryClientProvider>,
    );
    await screen.findByText(/R\$\s520,00/);

    await act(async () => {
      await cliente.invalidateQueries({ queryKey: ["conversor", "taxas"] });
    });
    const botao = await screen.findByRole("button", { name: "Tentar de novo" });
    fireEvent.click(botao);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Tentar de novo" })).toHaveAttribute("aria-disabled", "true");
      expect(screen.getByRole("alert").parentElement).toHaveAttribute("aria-busy", "true");
    });

    await act(async () => liberar({ obtidoEm: "2026-09-30T10:00:00Z", taxas: {} }));
  });

  it("INT-CALC-T4: único role=status do Conversor permanece montado e vazio com taxas válidas e anuncia sem cotação hoje ao trocar para moeda sem taxa", async () => {
    invokeMock.mockImplementation((comando: string) => {
      if (comando === "conversor_taxas") {
        return Promise.resolve({
          obtidoEm: "2026-09-30T10:00:00Z",
          taxas: { USD: { taxaBrlNanos: 5_200_000_000, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" } },
        });
      }
      return Promise.resolve({ moeda: "USD", pontos: [], historicoDesde: null, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" });
    });
    Element.prototype.scrollIntoView = () => {};
    renderizar();

    const regiao = await screen.findByRole("region", { name: "Valor em BRL" });
    await within(regiao).findByText(/R\$\s520,00/);

    const statusConversor = () => screen.getAllByRole("status").filter((el) => !el.closest('[role="group"]'));
    expect(statusConversor()).toHaveLength(1);
    const noStatus = statusConversor()[0];
    expect(noStatus).toHaveTextContent("");
    expect(noStatus.className).toContain("sr-only");

    fireEvent.click(document.getElementById("conv-de") as HTMLElement);
    fireEvent.click(await screen.findByText("Euro"));

    await waitFor(() => expect(noStatus).toHaveTextContent(/EUR sem cotação hoje/));
    expect(statusConversor()).toEqual([noStatus]);
    expect(within(noStatus).queryByRole("button")).toBeNull();
  });

  it("INT-CALC-T5: SeletorMoeda mantém live region sr-only sempre montada no Command anunciando resultados e ausência de correspondência", async () => {
    invokeMock.mockReturnValue(new Promise(() => {}));
    Element.prototype.scrollIntoView = () => {};
    renderizar();

    fireEvent.click(document.getElementById("conv-de") as HTMLElement);
    const busca = await screen.findByRole("combobox", { name: "Buscar moeda ou país" });
    const command = busca.closest('[data-slot="command"]') as HTMLElement;
    expect(command).not.toBeNull();
    const statusBusca = within(command).getByRole("status");
    expect(statusBusca).toHaveAttribute("aria-live", "polite");
    expect(statusBusca.className).toContain("sr-only");

    fireEvent.change(busca, { target: { value: "suica" } });
    expect(statusBusca).toHaveTextContent(/1/);

    fireEvent.change(busca, { target: { value: "zzzz" } });
    expect(statusBusca).toHaveTextContent("Nenhuma moeda encontrada.");
  });

  it("INT2-CALC-T1: resposta vazia (offline) mostra alerta e 'Tentar de novo' sem 'Escolher outra moeda' nem histórico, e recupera ao tentar de novo", async () => {
    let tentativas = 0;
    invokeMock.mockImplementation((comando: string) => {
      if (comando === "conversor_taxas") {
        tentativas += 1;
        return tentativas === 1
          ? Promise.resolve({ taxas: {}, obtidoEm: "2026-09-28T12:00:00Z" })
          : Promise.resolve({
              obtidoEm: "2026-09-28T12:00:00Z",
              taxas: { USD: { taxaBrlNanos: 5_200_000_000, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" } },
            });
      }
      if (comando === "conversor_historico") {
        return Promise.resolve({ moeda: "USD", pontos: [], historicoDesde: null, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" });
      }
      return Promise.reject(new Error(`comando inesperado: ${comando}`));
    });

    renderizar();

    expect(await screen.findByRole("alert")).toHaveTextContent(/Não foi possível buscar as cotações agora/);
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Escolher outra moeda" })).toBeNull();
    expect(screen.queryByText(/sem cotação hoje/)).toBeNull();
    expect(invokeMock).not.toHaveBeenCalledWith("conversor_historico", expect.anything());

    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    const regiao = await screen.findByRole("region", { name: "Valor em BRL" });
    await within(regiao).findByText(/R\$\s520,00/);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("INT2-CALC-T2: popover do seletor de moeda expõe nome acessível 'Selecionar moeda'", async () => {
    invokeMock.mockReturnValue(new Promise(() => {}));
    Element.prototype.scrollIntoView = () => {};
    renderizar();

    fireEvent.click(document.getElementById("conv-de") as HTMLElement);
    expect(await screen.findByRole("dialog", { name: "Selecionar moeda" })).toBeInTheDocument();
  });

  it("INT2-CALC-T3: selecionar a mesma moeda em De e Para não monta TendenciaDoPar nem dispara conversor_historico", async () => {
    let liberarTaxas!: (v: unknown) => void;
    invokeMock.mockImplementation((comando: string) => {
      if (comando === "conversor_taxas") {
        return new Promise((r) => {
          liberarTaxas = r;
        });
      }
      return Promise.resolve({ moeda: "USD", pontos: [], historicoDesde: null, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" });
    });
    Element.prototype.scrollIntoView = () => {};
    renderizar();

    fireEvent.click(document.getElementById("conv-para") as HTMLElement);
    const busca = await screen.findByPlaceholderText("Buscar moeda ou país…");
    fireEvent.change(busca, { target: { value: "USD" } });
    fireEvent.click(within(await screen.findByRole("listbox")).getByText("Dólar Americano"));

    await act(async () =>
      liberarTaxas({
        obtidoEm: "2026-09-30T10:00:00Z",
        taxas: { USD: { taxaBrlNanos: 5_200_000_000, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" } },
      }),
    );

    await screen.findByText(/US\$\s100,00/);
    expect(screen.queryByRole("group", { name: /Tendência/ })).toBeNull();
    expect(invokeMock).not.toHaveBeenCalledWith("conversor_historico", expect.anything());
  });

  it("INT2-CALC-T4: com dado prévio em cache, 'Tentar de novo' mantém foco no botão após nova falha e só move para o resultado quando o refetch vence", async () => {
    let tentativas = 0;
    invokeMock.mockImplementation((comando: string) => {
      if (comando !== "conversor_taxas") {
        return Promise.resolve({ moeda: "USD", pontos: [], historicoDesde: null, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" });
      }
      tentativas += 1;
      if (tentativas === 1 || tentativas === 4) {
        return Promise.resolve({
          obtidoEm: "2026-09-30T10:00:00Z",
          taxas: { USD: { taxaBrlNanos: 5_200_000_000, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" } },
        });
      }
      return Promise.reject(new Error("falha de rede"));
    });

    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={cliente}>
        <Conversor />
      </QueryClientProvider>,
    );
    await screen.findByText(/R\$\s520,00/);

    await act(async () => {
      await cliente.invalidateQueries({ queryKey: ["conversor", "taxas"] });
    });

    const botao = await screen.findByRole("button", { name: "Tentar de novo" });
    act(() => botao.focus());
    fireEvent.click(botao);

    await waitFor(() => expect(tentativas).toBe(3));
    await waitFor(() => expect(screen.getByRole("button", { name: "Tentar de novo" })).not.toHaveAttribute("aria-disabled"));
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull());
    expect(screen.getByRole("region", { name: "Valor em BRL" })).toHaveFocus();
  });

  it("INT2-CALC-T4b: mover foco para outro campo durante refetch com cache prévio impede que o sucesso roube o foco", async () => {
    let tentativas = 0;
    let liberar!: (v: unknown) => void;
    const respostaUsd = {
      obtidoEm: "2026-09-30T10:00:00Z",
      taxas: { USD: { taxaBrlNanos: 5_200_000_000, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" } },
    };
    invokeMock.mockImplementation((comando: string) => {
      if (comando !== "conversor_taxas") {
        return Promise.resolve({ moeda: "USD", pontos: [], historicoDesde: null, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" });
      }
      tentativas += 1;
      if (tentativas === 1) return Promise.resolve(respostaUsd);
      if (tentativas === 2) return Promise.reject(new Error("falha de rede"));
      return new Promise((r) => {
        liberar = r;
      });
    });

    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={cliente}>
        <Conversor />
      </QueryClientProvider>,
    );
    await screen.findByText(/R\$\s520,00/);

    await act(async () => {
      await cliente.invalidateQueries({ queryKey: ["conversor", "taxas"] });
    });

    const botao = await screen.findByRole("button", { name: "Tentar de novo" });
    act(() => botao.focus());
    fireEvent.click(botao);
    await waitFor(() => expect(tentativas).toBe(3));

    const campo = screen.getByLabelText(/Valor em USD/);
    act(() => campo.focus());
    expect(campo).toHaveFocus();

    await act(async () => liberar(respostaUsd));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull());
    expect(campo).toHaveFocus();
  });

  it("INT2-CALC-T5: useConversorTaxas com QueryClient padrão falha na 1ª tentativa sem retries", async () => {
    invokeMock.mockRejectedValue(new Error("falha de rede"));
    const clientePadrao = new QueryClient();
    render(
      <QueryClientProvider client={clientePadrao}>
        <Conversor />
      </QueryClientProvider>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(/Não foi possível buscar as cotações agora/);
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it("pares frequentes: clicar em EUR → BRL e GBP → BRL atualiza aria-pressed, seletores e resultado", async () => {
    invokeMock.mockImplementation((comando: string) => {
      if (comando === "conversor_taxas") {
        return Promise.resolve({
          obtidoEm: "2026-09-30T10:00:00Z",
          taxas: {
            USD: { taxaBrlNanos: 5_200_000_000, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" },
            EUR: { taxaBrlNanos: 6_000_000_000, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" },
            GBP: { taxaBrlNanos: 7_000_000_000, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" },
          },
        });
      }
      return Promise.resolve({ moeda: "USD", pontos: [], historicoDesde: null, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" });
    });
    renderizar();

    const grupoPares = screen.getByRole("group", { name: "Pares frequentes" });
    const chipUsd = within(grupoPares).getByRole("button", { name: "USD → BRL" });
    const chipEur = within(grupoPares).getByRole("button", { name: "EUR → BRL" });
    const chipGbp = within(grupoPares).getByRole("button", { name: "GBP → BRL" });

    expect(chipUsd).toHaveAttribute("aria-pressed", "true");
    expect(chipUsd.className).toContain("border-cta/55");
    expect(chipEur).toHaveAttribute("aria-pressed", "false");
    expect(chipGbp).toHaveAttribute("aria-pressed", "false");
    await screen.findByText(/R\$\s520,00/);

    fireEvent.click(chipEur);
    expect(chipUsd).toHaveAttribute("aria-pressed", "false");
    expect(chipEur).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText(/Valor em EUR/)).toBeInTheDocument();
    expect(await screen.findByText(/R\$\s600,00/)).toBeInTheDocument();

    fireEvent.click(chipGbp);
    expect(chipEur).toHaveAttribute("aria-pressed", "false");
    expect(chipGbp).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText(/Valor em GBP/)).toBeInTheDocument();
    expect(await screen.findByText(/R\$\s700,00/)).toBeInTheDocument();
  });
});
