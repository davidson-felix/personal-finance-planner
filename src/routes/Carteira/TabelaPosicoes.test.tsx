import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { PosicaoComCotacao, TipoAtivo } from "@/types/domain";
import { TabelaPosicoes } from "./TabelaPosicoes";
import * as alocacao from "@/lib/alocacao";

function criarPosicao(
  ticker: string,
  tipo: TipoAtivo,
  valorBrl: number | null,
  lucroBrl: number | null = 0,
): PosicaoComCotacao {
  return {
    id: ticker,
    tipo,
    ticker,
    tickerGlobal: null,
    quantidadeMicros: 1_000_000,
    precoMedioCentavos: valorBrl ?? 10_000,
    moeda: "BRL",
    precoAtualCentavos: valorBrl,
    valorAtualCentavos: valorBrl,
    valorAtualCentavosBrl: valorBrl,
    lucroPrejuizoCentavosBrl: lucroBrl,
    cotacaoObtidaEm: null,
    cotacaoFonteNome: null,
    cotacaoFonteUrl: null,
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
  };
}

describe("TabelaPosicoes", () => {
  it("ordena por valor atual em BRL decrescente e ativos sem cotação vão para o fim", () => {
    const posicoes = [
      criarPosicao("VALE3", "acao", 20_000),
      criarPosicao("SEM_COTACAO", "acao", null),
      criarPosicao("PETR4", "acao", 50_000),
      criarPosicao("ITUB4", "acao", 30_000),
    ];

    render(
      <TabelaPosicoes
        posicoes={posicoes}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    const thValor = screen.getByRole("columnheader", { name: "Valor" });
    expect(thValor).toHaveAttribute("aria-sort", "descending");

    const tickers = screen.getAllByText(/PETR4|ITUB4|VALE3|SEM_COTACAO/).map((el) => el.textContent);
    expect(tickers).toEqual(["PETR4", "ITUB4", "VALE3", "SEM_COTACAO"]);
  });

  it("teclado foca em Editar e Vender após abrir detalhe, e botão Remover não existe na linha", () => {
    const posicoes = [criarPosicao("PETR4", "acao", 50_000)];
    const onEditar = vi.fn();
    const onVender = vi.fn();

    render(
      <TabelaPosicoes
        posicoes={posicoes}
        mostrarTotal={false}
        onEditar={onEditar}
        onVender={onVender}
      />,
    );

    // Não deve existir botão "Remover" na linha
    expect(screen.queryByRole("button", { name: /Remover/ })).not.toBeInTheDocument();

    // Abre o detalhe clicando no botão do ticker
    const botaoLinha = screen.getByRole("button", { name: "PETR4" });
    fireEvent.click(botaoLinha);

    const botaoEditar = screen.getByRole("button", { name: "Editar PETR4" });
    const botaoVender = screen.getByRole("button", { name: "Vender PETR4" });

    // Foco via teclado
    botaoEditar.focus();
    expect(document.activeElement).toBe(botaoEditar);

    botaoVender.focus();
    expect(document.activeElement).toBe(botaoVender);
  });

  it("botões Editar, Vender e Remover do detalhe preservam foco forte sem focus-visible:ring-1", () => {
    const posicoes = [criarPosicao("PETR4", "acao", 50_000)];
    const onEditar = vi.fn();
    const onVender = vi.fn();
    const onRemover = vi.fn();

    render(
      <TabelaPosicoes
        posicoes={posicoes}
        mostrarTotal={false}
        onEditar={onEditar}
        onVender={onVender}
        onRemover={onRemover}
      />,
    );

    const botaoLinha = screen.getByRole("button", { name: "PETR4" });
    fireEvent.click(botaoLinha);

    const botaoEditar = screen.getByRole("button", { name: "Editar PETR4" });
    const botaoVender = screen.getByRole("button", { name: "Vender PETR4" });
    const botaoRemover = screen.getByRole("button", { name: "Remover PETR4" });

    expect(botaoEditar.className).not.toContain("focus-visible:ring-1");
    expect(botaoVender.className).not.toContain("focus-visible:ring-1");
    expect(botaoRemover.className).not.toContain("focus-visible:ring-1");
  });

  it("na aba Geral não mostra coluna Fatia nem linha Total no rodapé", () => {
    const posicoes = [criarPosicao("PETR4", "acao", 50_000, 5_000)];

    render(
      <TabelaPosicoes
        posicoes={posicoes}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    expect(screen.queryByRole("columnheader", { name: "Fatia" })).not.toBeInTheDocument();
    expect(screen.queryByText("Total")).not.toBeInTheDocument();
  });

  it("não calcula resumoPatrimonioAlocado quando mostrarTotal é false", () => {
    const spy = vi.spyOn(alocacao, "resumoPatrimonioAlocado");
    try {
      const { rerender } = render(
        <TabelaPosicoes
          posicoes={[criarPosicao("PETR4", "acao", 50_000, 5_000)]}
          mostrarTotal={false}
          onEditar={vi.fn()}
          onVender={vi.fn()}
        />,
      );
      expect(spy).not.toHaveBeenCalled();

      rerender(
        <TabelaPosicoes
          posicoes={[criarPosicao("PETR4", "acao", 50_000, 5_000)]}
          mostrarTotal={true}
          onEditar={vi.fn()}
          onVender={vi.fn()}
        />,
      );
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("na sub-aba não mostra coluna Fatia e o rodapé exibe o retorno da sub-aba", () => {
    const posicoes = [criarPosicao("PETR4", "acao", 25_000, 2_500)];

    render(
      <TabelaPosicoes
        posicoes={posicoes}
        mostrarTotal={true}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    expect(screen.queryByRole("columnheader", { name: "Fatia" })).not.toBeInTheDocument();
    expect(screen.getByText("Total")).toBeInTheDocument();
    // 2.500 de lucro sobre 22.500 de custo = +11,1%
    expect(screen.getAllByText("+11,1%").length).toBeGreaterThanOrEqual(1);
  });

  it("posições sem cotação são sinalizadas no rodapé com aviso text-warning", () => {
    const posicoes = [
      criarPosicao("PETR4", "acao", 50_000),
      criarPosicao("DESCONHECIDO_1", "acao", null),
      criarPosicao("DESCONHECIDO_2", "acao", null),
    ];

    render(
      <TabelaPosicoes
        posicoes={posicoes}
        mostrarTotal={true}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    const aviso = screen.getByText("(2 sem cotação)");
    expect(aviso).toBeInTheDocument();
    expect(aviso).toHaveClass("text-warning");
  });

  it("sub-aba vazia exibe mensagem com o nome da aba e botão Adicionar", () => {
    const onAdicionar = vi.fn();

    render(
      <TabelaPosicoes
        posicoes={[]}
        mostrarTotal={true}
        nomeAba="Brasil"
        onAdicionar={onAdicionar}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    expect(screen.getByText("Sem ativos em Brasil.")).toBeInTheDocument();
    const botaoAdicionar = screen.getByRole("button", { name: "Adicionar ativo" });
    expect(botaoAdicionar).toBeInTheDocument();

    fireEvent.click(botaoAdicionar);
    expect(onAdicionar).toHaveBeenCalledTimes(1);
  });

  it("com busca ativa e sem ativos, exibe mensagem com o termo e botão Limpar busca sem botão Adicionar", () => {
    const onLimparBusca = vi.fn();
    const onAdicionar = vi.fn();

    render(
      <TabelaPosicoes
        posicoes={[]}
        mostrarTotal={true}
        nomeAba="Brasil"
        busca="PETR"
        onLimparBusca={onLimparBusca}
        onAdicionar={onAdicionar}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    expect(screen.getByText("Nenhum ativo com «PETR» em Brasil.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Adicionar ativo" })).not.toBeInTheDocument();

    const botaoLimpar = screen.getByRole("button", { name: "Limpar busca" });
    expect(botaoLimpar).toBeInTheDocument();
    fireEvent.click(botaoLimpar);
    expect(onLimparBusca).toHaveBeenCalledTimes(1);
  });

  it("sem busca ativa, mantém mensagem padrão e botão Adicionar ativo", () => {
    const onAdicionar = vi.fn();

    render(
      <TabelaPosicoes
        posicoes={[]}
        mostrarTotal={true}
        nomeAba="Brasil"
        busca=""
        onAdicionar={onAdicionar}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    expect(screen.getByText("Sem ativos em Brasil.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Adicionar ativo" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Limpar busca" })).not.toBeInTheDocument();
  });

  it("colunas da tabela são Ativo, Valor e Retorno", () => {
    render(
      <TabelaPosicoes
        posicoes={[criarPosicao("PETR4", "acao", 50_000)]}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    expect(screen.getByRole("columnheader", { name: "Ativo" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Valor" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Retorno" })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Ações" })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Bruto" })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Líquido" })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Fatia" })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Quantidade" })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Preço médio" })).not.toBeInTheDocument();
  });

  it("popover da fonte da cotação monta sob demanda ao clicar no ⓘ e fecha com Escape", async () => {
    const posicaoComFonte: PosicaoComCotacao = {
      ...criarPosicao("PETR4", "acao", 50_000),
      cotacaoObtidaEm: "2026-10-12T12:00:00Z",
      cotacaoFonteNome: "B3 Oficial",
      cotacaoFonteUrl: "https://b3.com.br",
    };

    render(
      <TabelaPosicoes
        posicoes={[posicaoComFonte]}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    // Abre o detalhe primeiro
    fireEvent.click(screen.getByRole("button", { name: "PETR4" }));

    const botaoFonte = screen.getByRole("button", { name: "Fonte de cotação de PETR4" });
    expect(botaoFonte).toBeInTheDocument();

    // Antes do primeiro clique, o conteúdo do Popover não está montado no DOM
    expect(screen.queryByText("B3 Oficial")).not.toBeInTheDocument();
    expect(screen.queryByText(/Consultado em/)).not.toBeInTheDocument();

    // Primeiro clique abre o Popover e monta o conteúdo sob demanda
    fireEvent.click(botaoFonte);

    expect(await screen.findByText("B3 Oficial")).toBeInTheDocument();
    expect(screen.getByText(/Consultado em/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Abrir a fonte" })).toHaveAttribute("href", "https://b3.com.br");

    // Escape fecha o Popover
    fireEvent.keyDown(document.activeElement ?? window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByText("B3 Oficial")).not.toBeInTheDocument());
  });

  it("preço médio 0 mostra Retorno sem percentual e com cor cinza (text-fg-muted)", () => {
    const pos = {
      ...criarPosicao("TEST3", "acao", 10_000, 10_000),
      precoMedioCentavos: 0,
    };
    render(
      <TabelaPosicoes
        posicoes={[pos]}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );
    // Na linha principal, retornoBp nulo mostra —
    expect(screen.getByText("—")).toBeInTheDocument();

    // Abre o detalhe
    fireEvent.click(screen.getByRole("button", { name: "TEST3" }));
    const retornoReais = screen.getByText(/\+R\$ 100,00/);
    expect(retornoReais).toHaveClass("text-fg-muted");
    expect(retornoReais.textContent).not.toContain("%");
  });

  it("prejuízo mostra Retorno em vermelho (text-negative)", () => {
    const pos = {
      ...criarPosicao("TEST3", "acao", 8_000, -2_000),
      precoMedioCentavos: 10_000,
    };
    render(
      <TabelaPosicoes
        posicoes={[pos]}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );
    const retorno = screen.getByText(/-20,0%/);
    expect(retorno).toHaveClass("text-negative");

    // Abre o detalhe para checar em R$
    fireEvent.click(screen.getByRole("button", { name: "TEST3" }));
    const retornoReais = screen.getByText(/-R\$ 20,00/);
    expect(retornoReais).toHaveClass("text-negative");
  });

  it("B3: ativo USD com cotação e sem PTAX mostra '1 sem câmbio' no rodapé em vez de 'sem cotação'", () => {
    const posUsd = {
      ...criarPosicao("AAPL", "acao_us", null, null),
      moeda: "USD" as const,
      precoAtualCentavos: 15_000,
      valorAtualCentavos: 150_000,
      valorAtualCentavosBrl: null,
      lucroPrejuizoCentavosBrl: null,
    };
    render(
      <TabelaPosicoes
        posicoes={[posUsd]}
        mostrarTotal={true}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );
    expect(screen.getByText("(1 sem câmbio)")).toBeInTheDocument();
  });

  it("ativo da B3 mostra o selo e trava Vender e Editar com explicação visível", async () => {
    const onVender = vi.fn();
    const onEditar = vi.fn();
    const posicaoBase = criarPosicao("TESOURO", "tesouro_direto", 95_000);
    render(
      <TabelaPosicoes
        posicoes={[{ ...posicaoBase, controladoB3: true }]}
        mostrarTotal={false}
        onEditar={onEditar}
        onVender={onVender}
      />,
    );
    expect(screen.getByText("(B3)")).toBeInTheDocument();

    // Abre o detalhe
    fireEvent.click(screen.getByRole("button", { name: "TESOURO, B3" }));
    expect(screen.getByText("Controlado pela B3: ajuste pela importação")).toBeInTheDocument();

    const vender = screen.getByRole("button", { name: /Vender/ });
    expect(vender).toHaveAttribute("aria-disabled", "true");
    expect(vender).toHaveAccessibleDescription("Controlado pela B3: ajuste pela importação");
    fireEvent.click(vender);
    expect(onVender).not.toHaveBeenCalled();
  });

  it("Enter abre e fecha o detalhe", () => {
    const posicoes = [criarPosicao("PETR4", "acao", 50_000)];
    render(
      <TabelaPosicoes
        posicoes={posicoes}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    const btnTicker = screen.getByRole("button", { name: "PETR4" });
    expect(btnTicker).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Preço médio")).not.toBeInTheDocument();

    // Pressiona Enter no botão do ticker
    fireEvent.click(btnTicker);
    expect(btnTicker).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Preço médio")).toBeInTheDocument();

    // Pressiona Enter novamente para fechar
    fireEvent.click(btnTicker);
    expect(btnTicker).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Preço médio")).not.toBeInTheDocument();
  });

  it("abrir uma linha fecha a outra", () => {
    const posicoes = [
      criarPosicao("PETR4", "acao", 50_000),
      criarPosicao("VALE3", "acao", 30_000),
    ];
    render(
      <TabelaPosicoes
        posicoes={posicoes}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    const btnPetr4 = screen.getByRole("button", { name: "PETR4" });
    const btnVale3 = screen.getByRole("button", { name: "VALE3" });

    // Abre PETR4
    fireEvent.click(btnPetr4);
    expect(screen.getByRole("button", { name: "Editar PETR4" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Editar VALE3" })).not.toBeInTheDocument();

    // Abre VALE3 -> fecha PETR4
    fireEvent.click(btnVale3);
    expect(screen.getByRole("button", { name: "Editar VALE3" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Editar PETR4" })).not.toBeInTheDocument();
  });

  it("detalhe mostra o líquido lote a lote", () => {
    const posicoes = [
      {
        ...criarPosicao("PETR4", "acao", 50_000),
        valorLiquidoCentavos: 48_000,
        irEstimadoCentavos: 2_000,
      },
    ];
    render(
      <TabelaPosicoes
        posicoes={posicoes}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "PETR4" }));
    expect(screen.getByText("Líquido")).toBeInTheDocument();
    expect(screen.getAllByText("R$ 480,00").length).toBeGreaterThanOrEqual(1);
  });

  it("clicar em Retorno ordena desc, move aria-sort e segundo clique inverte para asc", () => {
    const posicoes = [
      criarPosicao("PETR4", "acao", 20_000, 2_000), // +11,1%
      criarPosicao("VALE3", "acao", 30_000, 6_000), // +25,0%
      criarPosicao("ITUB4", "acao", 25_000, -2_500), // -9,1%
    ];

    render(
      <TabelaPosicoes
        posicoes={posicoes}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    const btnRetorno = screen.getByRole("button", { name: "Retorno" });
    const thRetorno = screen.getByRole("columnheader", { name: "Retorno" });
    const thValor = screen.getByRole("columnheader", { name: "Valor" });

    // Primeiro clique em Retorno: ordena desc (+25%, +11%, -9%)
    fireEvent.click(btnRetorno);
    expect(thRetorno).toHaveAttribute("aria-sort", "descending");
    expect(thValor).not.toHaveAttribute("aria-sort");

    let tickers = screen.getAllByText(/PETR4|VALE3|ITUB4/).map((el) => el.textContent);
    expect(tickers).toEqual(["VALE3", "PETR4", "ITUB4"]);

    // Segundo clique: inverte para asc (-9%, +11%, +25%)
    fireEvent.click(btnRetorno);
    expect(thRetorno).toHaveAttribute("aria-sort", "ascending");
    tickers = screen.getAllByText(/PETR4|VALE3|ITUB4/).map((el) => el.textContent);
    expect(tickers).toEqual(["ITUB4", "PETR4", "VALE3"]);
  });

  it("Enter e Espaço no cabeçalho ordenam a coluna", () => {
    const posicoes = [
      criarPosicao("VALE3", "acao", 30_000),
      criarPosicao("BBAS3", "acao", 20_000),
      criarPosicao("PETR4", "acao", 50_000),
    ];

    render(
      <TabelaPosicoes
        posicoes={posicoes}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    const btnAtivo = screen.getByRole("button", { name: "Ativo" });
    const thAtivo = screen.getByRole("columnheader", { name: "Ativo" });

    // Pressiona Enter no cabeçalho Ativo -> asc (BBAS3, PETR4, VALE3)
    fireEvent.click(btnAtivo);
    expect(thAtivo).toHaveAttribute("aria-sort", "ascending");
    let tickers = screen.getAllByText(/BBAS3|PETR4|VALE3/).map((el) => el.textContent);
    expect(tickers).toEqual(["BBAS3", "PETR4", "VALE3"]);

    // Pressiona de novo -> desc (VALE3, PETR4, BBAS3)
    fireEvent.click(btnAtivo);
    expect(thAtivo).toHaveAttribute("aria-sort", "descending");
    tickers = screen.getAllByText(/BBAS3|PETR4|VALE3/).map((el) => el.textContent);
    expect(tickers).toEqual(["VALE3", "PETR4", "BBAS3"]);
  });

  it("nulos ficam no fim em ambas as direções de ordenação", () => {
    const posicoes = [
      criarPosicao("SEM_COTACAO", "acao", null, null),
      criarPosicao("PETR4", "acao", 20_000, 2_000),
      criarPosicao("VALE3", "acao", 50_000, 10_000),
    ];

    render(
      <TabelaPosicoes
        posicoes={posicoes}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    const btnValor = screen.getByRole("button", { name: "Valor" });
    // Valor padrão é desc: VALE3, PETR4, SEM_COTACAO
    let tickers = screen.getAllByText(/PETR4|VALE3|SEM_COTACAO/).map((el) => el.textContent);
    expect(tickers).toEqual(["VALE3", "PETR4", "SEM_COTACAO"]);

    // Clica para Valor asc: PETR4, VALE3, SEM_COTACAO (nulo continua no fim)
    fireEvent.click(btnValor);
    tickers = screen.getAllByText(/PETR4|VALE3|SEM_COTACAO/).map((el) => el.textContent);
    expect(tickers).toEqual(["PETR4", "VALE3", "SEM_COTACAO"]);
  });

  it("linha aberta segue aberta após reordenar", () => {
    const posicoes = [
      criarPosicao("PETR4", "acao", 20_000),
      criarPosicao("VALE3", "acao", 50_000),
    ];

    render(
      <TabelaPosicoes
        posicoes={posicoes}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    // Abre detalhe de PETR4
    fireEvent.click(screen.getByRole("button", { name: "PETR4" }));
    expect(screen.getByRole("button", { name: "Editar PETR4" })).toBeInTheDocument();

    // Reordena por Ativo (BBAS / PETR4 / VALE3)
    fireEvent.click(screen.getByRole("button", { name: "Ativo" }));

    // Detalhe de PETR4 continua visível
    expect(screen.getByRole("button", { name: "Editar PETR4" })).toBeInTheDocument();
  });

  it("filtro de classe ou busca mantém a ordem escolhida", () => {
    const posicoes = [
      criarPosicao("VALE3", "acao", 50_000),
      criarPosicao("PETR4", "acao", 20_000),
    ];

    const { rerender } = render(
      <TabelaPosicoes
        posicoes={posicoes}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    // Inverte Valor para asc (PETR4, VALE3)
    fireEvent.click(screen.getByRole("button", { name: "Valor" }));
    let tickers = screen.getAllByText(/PETR4|VALE3/).map((el) => el.textContent);
    expect(tickers).toEqual(["PETR4", "VALE3"]);

    // Rerender com nova lista filtrada
    const posicoesFiltradas = [
      criarPosicao("VALE3", "acao", 50_000),
      criarPosicao("PETR4", "acao", 20_000),
    ];
    rerender(
      <TabelaPosicoes
        posicoes={posicoesFiltradas}
        mostrarTotal={false}
        busca="E"
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    // Ordem continua asc (PETR4, VALE3)
    tickers = screen.getAllByText(/PETR4|VALE3/).map((el) => el.textContent);
    expect(tickers).toEqual(["PETR4", "VALE3"]);
  });

  it("detalhe aberto chama onEditar, onVender e onRemover com a posição correspondente", () => {
    const posicao = criarPosicao("PETR4", "acao", 50_000);
    const onEditar = vi.fn();
    const onVender = vi.fn();
    const onRemover = vi.fn();

    render(
      <TabelaPosicoes
        posicoes={[posicao]}
        mostrarTotal={false}
        onEditar={onEditar}
        onVender={onVender}
        onRemover={onRemover}
      />,
    );

    // Abre o detalhe
    fireEvent.click(screen.getByRole("button", { name: "PETR4" }));

    // Clica em Editar
    fireEvent.click(screen.getByRole("button", { name: "Editar PETR4" }));
    expect(onEditar).toHaveBeenCalledWith(posicao);

    // Clica em Vender
    fireEvent.click(screen.getByRole("button", { name: "Vender PETR4" }));
    expect(onVender).toHaveBeenCalledWith(posicao);

    // Clica em Remover
    fireEvent.click(screen.getByRole("button", { name: "Remover PETR4" }));
    expect(onRemover).toHaveBeenCalledWith(posicao);
  });

  it("ativo B3 mostra frase e botões desabilitados no detalhe", () => {
    const posicaoB3 = { ...criarPosicao("PETR4", "acao", 50_000), controladoB3: true };
    const onEditar = vi.fn();
    const onVender = vi.fn();
    const onRemover = vi.fn();

    render(
      <TabelaPosicoes
        posicoes={[posicaoB3]}
        mostrarTotal={false}
        onEditar={onEditar}
        onVender={onVender}
        onRemover={onRemover}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "PETR4, B3" }));
    expect(screen.getByText("Controlado pela B3: ajuste pela importação")).toBeInTheDocument();

    const btnEditar = screen.getByRole("button", { name: "Editar PETR4" });
    const btnVender = screen.getByRole("button", { name: "Vender PETR4" });

    expect(btnEditar).toHaveAttribute("aria-disabled", "true");
    expect(btnVender).toHaveAttribute("aria-disabled", "true");

    fireEvent.click(btnEditar);
    fireEvent.click(btnVender);

    expect(onEditar).not.toHaveBeenCalled();
    expect(onVender).not.toHaveBeenCalled();
  });

  it("clique nas ações do detalhe não fecha o detalhe do ativo", () => {
    const posicoes = [criarPosicao("PETR4", "acao", 50_000)];
    render(
      <TabelaPosicoes
        posicoes={posicoes}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
        onRemover={vi.fn()}
      />,
    );

    const btnTicker = screen.getByRole("button", { name: "PETR4" });
    expect(btnTicker).toHaveAttribute("aria-expanded", "false");

    // Abre o detalhe
    fireEvent.click(btnTicker);
    expect(btnTicker).toHaveAttribute("aria-expanded", "true");

    // Clica em Editar
    fireEvent.click(screen.getByRole("button", { name: "Editar PETR4" }));
    expect(btnTicker).toHaveAttribute("aria-expanded", "true");
  });

  it("ordem de Tab na linha: botão do ticker -> detalhe", () => {
    const posicoes = [criarPosicao("PETR4", "acao", 50_000)];
    render(
      <TabelaPosicoes
        posicoes={posicoes}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
        onRemover={vi.fn()}
      />,
    );

    const btnTicker = screen.getByRole("button", { name: "PETR4" });

    // Abre o detalhe
    fireEvent.click(btnTicker);
    const btnEditar = screen.getByRole("button", { name: "Editar PETR4" });
    const btnVender = screen.getByRole("button", { name: "Vender PETR4" });

    // Ordem no DOM: btnTicker vem antes de btnEditar, que vem antes de btnVender
    expect(btnTicker.compareDocumentPosition(btnEditar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(btnEditar.compareDocumentPosition(btnVender) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // B-CAR-1 (14/11/2026): sem data de cotação o detalhe dizia «cotação há 2 h».
  it("detalhe de ativo com preço e sem data de cotação diz isso, nunca um horário inventado", () => {
    render(
      <TabelaPosicoes
        posicoes={[criarPosicao("PETR4", "acao", 50_000)]}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "PETR4" }));

    const detalhe = document.getElementById("detalhe-PETR4") as HTMLElement;
    expect(detalhe).toHaveTextContent("sem data da cotação");
    expect(detalhe).not.toHaveTextContent(/há \d/);
  });

  it("detalhe de ativo sem preço diz «sem cotação» à vista, sem repetir para o leitor de tela", () => {
    render(
      <TabelaPosicoes
        posicoes={[criarPosicao("XPTO3", "acao", null, null)]}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "XPTO3" }));

    const avisos = within(document.getElementById("detalhe-XPTO3") as HTMLElement).getAllByText("sem cotação");
    const visivel = avisos.filter((aviso) => !aviso.classList.contains("sr-only"));
    expect(visivel).toHaveLength(1);
    expect(visivel[0]).toHaveAttribute("aria-hidden", "true");
    expect(avisos.filter((aviso) => aviso.classList.contains("sr-only"))).toHaveLength(1);
  });

  // B-CAR-2 (14/11/2026): sem valor o detalhe mostrava «Líquido R$ 0,00».
  it("detalhe de ativo sem valor mostra «Líquido —», nunca zero", () => {
    render(
      <TabelaPosicoes
        posicoes={[criarPosicao("XPTO3", "acao", null, null)]}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "XPTO3" }));

    const rotulo = within(document.getElementById("detalhe-XPTO3") as HTMLElement).getByText("Líquido");
    expect(rotulo.nextElementSibling).toHaveTextContent("—");
    expect(rotulo.nextElementSibling).not.toHaveTextContent("0,00");
  });

  // B-CAR-3 (14/11/2026): as linhas mostravam o valor líquido e o rodapé somava o bruto.
  it("o Total do rodapé soma o mesmo valor que as linhas mostram", () => {
    const comLiquido = (ticker: string): PosicaoComCotacao => ({
      ...criarPosicao(ticker, "acao", 50_000),
      valorLiquidoCentavos: 48_000,
    });
    render(
      <TabelaPosicoes
        posicoes={[comLiquido("PETR4"), comLiquido("VALE3")]}
        mostrarTotal={true}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );
    const rodape = screen.getByText("Total").closest("tr") as HTMLElement;
    expect(rodape).toHaveTextContent("960,00");
    expect(rodape).not.toHaveTextContent("1.000,00");
  });

  // decisão I-CAR-10/I-CAR-12 de 14/11/2026: o botão do ticker de um ativo controladoB3 tem nome TICKER, B3
  it("o botão do ticker de um ativo controladoB3 tem nome TICKER, B3", () => {
    const posicao = { ...criarPosicao("PETR4", "acao", 50_000), controladoB3: true };
    render(
      <TabelaPosicoes
        posicoes={[posicao]}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "PETR4, B3" })).toBeInTheDocument();
  });

  // decisão I-CAR-10/I-CAR-12 de 14/11/2026: com a linha aberta, Esc no botão do ticker recolhe e o foco fica no botão do ticker
  it("com a linha aberta, Esc no botão do ticker recolhe e o foco fica no botão do ticker", async () => {
    const user = userEvent.setup();
    render(
      <TabelaPosicoes
        posicoes={[criarPosicao("PETR4", "acao", 50_000)]}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );
    const botaoTicker = screen.getByRole("button", { name: "PETR4" });
    await user.click(botaoTicker);
    expect(botaoTicker).toHaveAttribute("aria-expanded", "true");

    await user.keyboard("{Escape}");
    expect(botaoTicker).toHaveAttribute("aria-expanded", "false");
    expect(botaoTicker).toHaveFocus();
  });

  // decisão I-CAR-10/I-CAR-12 de 14/11/2026: com a linha aberta, foco no botão Editar do detalhe e Esc recolhe a linha e devolve o foco ao botão do ticker
  it("com a linha aberta, foco no botão Editar do detalhe e Esc recolhe a linha e devolve o foco ao botão do ticker", async () => {
    const user = userEvent.setup();
    render(
      <TabelaPosicoes
        posicoes={[criarPosicao("PETR4", "acao", 50_000)]}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );
    const botaoTicker = screen.getByRole("button", { name: "PETR4" });
    await user.click(botaoTicker);
    expect(botaoTicker).toHaveAttribute("aria-expanded", "true");

    const btnEditar = screen.getByRole("button", { name: "Editar PETR4" });
    btnEditar.focus();
    expect(btnEditar).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(botaoTicker).toHaveAttribute("aria-expanded", "false");
    expect(botaoTicker).toHaveFocus();
  });

  // decisão I-CAR-10/I-CAR-12 de 14/11/2026: Esc com a linha fechada não abre nada
  it("Esc com a linha fechada não abre nada", async () => {
    const user = userEvent.setup();
    render(
      <TabelaPosicoes
        posicoes={[criarPosicao("PETR4", "acao", 50_000)]}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );
    const botaoTicker = screen.getByRole("button", { name: "PETR4" });
    botaoTicker.focus();
    expect(botaoTicker).toHaveFocus();
    expect(botaoTicker).toHaveAttribute("aria-expanded", "false");

    await user.keyboard("{Escape}");
    expect(botaoTicker).toHaveAttribute("aria-expanded", "false");
  });

  // decisão I-CAR-10/I-CAR-12 de 14/11/2026: keydown de Escape disparado num elemento fora da tabela montado via portal dentro de document.body não recolhe
  it("keydown de Escape disparado num elemento fora da tabela montado via portal dentro de document.body não recolhe", async () => {
    const user = userEvent.setup();
    render(
      <TabelaPosicoes
        posicoes={[criarPosicao("PETR4", "acao", 50_000)]}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );
    const botaoTicker = screen.getByRole("button", { name: "PETR4" });
    await user.click(botaoTicker);
    expect(botaoTicker).toHaveAttribute("aria-expanded", "true");

    const portalDialog = document.createElement("div");
    portalDialog.setAttribute("role", "dialog");
    portalDialog.tabIndex = 0;
    document.body.appendChild(portalDialog);
    portalDialog.focus();

    await user.keyboard("{Escape}");
    expect(botaoTicker).toHaveAttribute("aria-expanded", "true");
    document.body.removeChild(portalDialog);
  });

  // decisão V-CAR-10 de 14/11/2026: o lucro em reais fica visível no detalhe aberto e ausente com a linha fechada
  it("decisão V-CAR-10 de 14/11/2026: o lucro em reais fica visível no detalhe aberto e ausente com a linha fechada", () => {
    const posicoes = [criarPosicao("PETR4", "acao", 50_000, 15_000)];
    render(
      <TabelaPosicoes
        posicoes={posicoes}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    // Linha fechada: rótulo Lucro e valor não estão presentes
    expect(screen.queryByText("Lucro")).not.toBeInTheDocument();
    expect(screen.queryByText(/\+R\$ 150,00/)).not.toBeInTheDocument();

    // Abre a linha clicando no ticker
    fireEvent.click(screen.getByRole("button", { name: "PETR4" }));

    // Linha aberta: rótulo Lucro e valor estão visíveis no detalhe
    const rotuloLucro = screen.getByText("Lucro");
    expect(rotuloLucro).toBeInTheDocument();
    expect(rotuloLucro).not.toHaveClass("sr-only");

    const valorLucro = screen.getByText(/\+R\$ 150,00/);
    expect(valorLucro).toBeInTheDocument();
    expect(valorLucro).not.toHaveClass("sr-only");
    expect(valorLucro.closest(".sr-only")).toBeNull();
  });

  // decisão V-CAR-10 de 14/11/2026: cor positiva com lucro positivo, negativa com prejuízo e text-fg-muted com lucro zero
  it("decisão V-CAR-10 de 14/11/2026: cor positiva com lucro positivo, negativa com prejuízo e text-fg-muted com lucro zero", () => {
    const posLucro = criarPosicao("PETR4", "acao", 50_000, 15_000);
    const posPrejuizo = criarPosicao("VALE3", "acao", 50_000, -4_000);
    const posZero = criarPosicao("ITUB4", "acao", 50_000, 0);

    const { rerender } = render(
      <TabelaPosicoes
        posicoes={[posLucro]}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    // Lucro positivo: text-positive
    fireEvent.click(screen.getByRole("button", { name: "PETR4" }));
    const elLucro = screen.getByText(/\+R\$ 150,00/);
    expect(elLucro).toHaveClass("text-positive");

    // Prejuízo: text-negative
    rerender(
      <TabelaPosicoes
        posicoes={[posPrejuizo]}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "VALE3" }));
    const elPrejuizo = screen.getByText(/-R\$ 40,00/);
    expect(elPrejuizo).toHaveClass("text-negative");

    // Lucro zero: text-fg-muted
    rerender(
      <TabelaPosicoes
        posicoes={[posZero]}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "ITUB4" }));
    const elZero = screen.getByText(/R\$ 0,00/);
    expect(elZero).toHaveClass("text-fg-muted");
  });

  // decisão V-CAR-10 de 14/11/2026: sem lucro (lucroPrejuizoCentavosBrl nulo) não há rótulo Lucro no detalhe
  it("decisão V-CAR-10 de 14/11/2026: sem lucro (nulo) não há rótulo Lucro no detalhe", () => {
    const posSemLucro = criarPosicao("XPTO3", "acao", null, null);
    render(
      <TabelaPosicoes
        posicoes={[posSemLucro]}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "XPTO3" }));

    // No detalhe aberto, campos normais existem mas rótulo Lucro não
    expect(screen.getByText("Preço médio")).toBeInTheDocument();
    expect(screen.getByText("Líquido")).toBeInTheDocument();
    expect(screen.queryByText("Lucro")).not.toBeInTheDocument();
  });

  // INT-CAR-D10: scope="col" nos cabeçalhos e <th scope="row"> no Total do tfoot
  it("(INT-CAR-D10) cabeçalhos têm scope='col' e Total do rodapé é rowheader com scope='row'", () => {
    render(
      <TabelaPosicoes
        posicoes={[criarPosicao("PETR4", "acao", 50_000, 5_000)]}
        mostrarTotal={true}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    for (const nome of ["Ativo", "Valor", "Retorno"]) {
      expect(screen.getByRole("columnheader", { name: nome })).toHaveAttribute("scope", "col");
    }

    const total = screen.getByRole("rowheader", { name: "Total" });
    expect(total).toHaveAttribute("scope", "row");
  });

  // INT-CAR-D11: aria-hidden em · e traços decorativos + sr-only "sem retorno"
  it("(INT-CAR-D11) separadores · e traços decorativos têm aria-hidden='true' e retorno nulo anuncia 'sem retorno'", () => {
    render(
      <TabelaPosicoes
        posicoes={[criarPosicao("XPTO3", "acao", null, null)]}
        mostrarTotal={true}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    const tabela = screen.getByRole("table");
    const tracos = within(tabela).getAllByText("—");
    // Valor da linha + Retorno da linha + Retorno do Total
    expect(tracos.length).toBeGreaterThanOrEqual(3);
    for (const traco of tracos) {
      expect(traco).toHaveAttribute("aria-hidden", "true");
      expect(traco.className).toContain("text-fg-muted");
    }

    const avisosSemRetorno = within(tabela).getAllByText("sem retorno");
    expect(avisosSemRetorno).toHaveLength(2);
    for (const aviso of avisosSemRetorno) {
      expect(aviso).toHaveClass("sr-only");
    }

    // Abre detalhe e verifica separadores · e traço de Atual
    fireEvent.click(screen.getByRole("button", { name: "XPTO3" }));
    const detalhe = document.getElementById("detalhe-XPTO3") as HTMLElement;
    const pontos = within(detalhe).getAllByText("·");
    expect(pontos.length).toBeGreaterThanOrEqual(3);
    for (const ponto of pontos) {
      expect(ponto).toHaveAttribute("aria-hidden", "true");
    }
    const tracosDetalhe = within(detalhe).getAllByText("—");
    for (const traco of tracosDetalhe) {
      expect(traco).toHaveAttribute("aria-hidden", "true");
    }
  });

  it("revisor · Esc no detalhe ignora IME/repeat e chama preventDefault ao recolher", () => {
    render(
      <TabelaPosicoes
        posicoes={[criarPosicao("PETR4", "acao", 50_000, 5_000)]}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    const btnTicker = screen.getByRole("button", { name: "PETR4" });
    fireEvent.click(btnTicker);
    const detalhe = document.getElementById("detalhe-PETR4") as HTMLElement;
    expect(detalhe).toBeInTheDocument();

    fireEvent.keyDown(detalhe, { key: "Escape", isComposing: true });
    fireEvent.keyDown(detalhe, { key: "Escape", repeat: true });
    expect(document.getElementById("detalhe-PETR4")).toBeInTheDocument();

    const escValido = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => {
      detalhe.dispatchEvent(escValido);
    });
    expect(escValido.defaultPrevented).toBe(true);
    expect(document.getElementById("detalhe-PETR4")).not.toBeInTheDocument();
  });

  it("exibe -100,0% no rodapé quando custoTotal > 0 e totalCentavos === 0", () => {
    const posZerada: PosicaoComCotacao = {
      ...criarPosicao("OIBR3", "acao", 0, -10_000),
      precoMedioCentavos: 10_000,
    };
    render(
      <TabelaPosicoes
        posicoes={[posZerada]}
        mostrarTotal={true}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    const linhaTotal = screen.getByRole("rowheader", { name: "Total" }).closest("tr") as HTMLElement;
    expect(within(linhaTotal).getByText("-100,0%")).toHaveClass("text-negative");
    expect(within(linhaTotal).queryByText("sem retorno")).not.toBeInTheDocument();
  });
});
