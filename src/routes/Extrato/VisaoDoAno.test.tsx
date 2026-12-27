import { QueryClientProvider } from "@tanstack/react-query";
import { act, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { definirOculto } from "@/lib/privacidade";
import { criarQueryClient } from "@/lib/queryClient";
import type { RendaDoMesDto } from "@/types/renda";

configure({ asyncUtilTimeout: 5_000 });

const invokeCommandMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

import { VisaoDoAno } from "./VisaoDoAno";

const HOJE = new Date(2026, 5, 15);

function totalDoMes(total: number, contas = 3) {
  return { total, pendentes: 0, contas, porCategoria: {} };
}

function mesDaRenda(numero: number, extra: Partial<RendaDoMesDto> = {}): RendaDoMesDto {
  return {
    ano: "2026",
    mes: String(numero).padStart(2, "0"),
    contrachequeCentavos: null,
    extrasCentavos: 0,
    previstaCentavos: null,
    base: "nenhuma",
    totalCentavos: null,
    rendaExtraCentavos: 0,
    ...extra,
  };
}

function rendaDoAno() {
  return Array.from({ length: 12 }, (_, i) => {
    const n = i + 1;
    if (n === 3) return mesDaRenda(n, { contrachequeCentavos: 500_000, extrasCentavos: 30_000, base: "contracheque", totalCentavos: 530_000 });
    if (n === 4) return mesDaRenda(n, { contrachequeCentavos: 400_000, base: "contracheque", totalCentavos: 400_000 });
    if (n === 5) return mesDaRenda(n, { contrachequeCentavos: 300_000, base: "contracheque", totalCentavos: 300_000 });
    if (n === 2) return mesDaRenda(n, { extrasCentavos: 8_000 });
    return mesDaRenda(n);
  });
}

function cenario(renda: unknown = rendaDoAno()) {
  invokeCommandMock.mockImplementation((cmd: string) => {
    if (cmd === "scan_year_total") {
      return Promise.resolve({
        FEV: totalDoMes(120_000),
        MAR: totalDoMes(300_000),
        ABR: totalDoMes(450_000),
        MAI: totalDoMes(300_000),
        JUN: totalDoMes(200_000),
      });
    }
    if (cmd === "renda_do_ano") return Promise.resolve(renda);
    return Promise.resolve(null);
  });
}

function montar() {
  return render(
    <QueryClientProvider client={criarQueryClient()}>
      <VisaoDoAno ano="2026" mesSelecionado={undefined} onAbrirMes={() => {}} hoje={HOJE} />
    </QueryClientProvider>,
  );
}

/** A tabela mês a mês nasce recolhida (F4): abre antes de procurar uma linha. */
async function abrirMesAMes() {
  fireEvent.click(await screen.findByRole("button", { name: "Ver mês a mês" }));
}

async function linhaDe(mes: string) {
  const celula = await screen.findByText(mes, { selector: "td span, td button span, th span, th button span" });
  return celula.closest("tr") as HTMLElement;
}

function celulaDaColuna(linha: HTMLElement, coluna: string) {
  const cabecalhos = Array.from(
    (linha.closest("table") as HTMLElement).querySelectorAll("thead th"),
  ).map((th) => th.textContent?.trim());
  const indice = cabecalhos.indexOf(coluna);
  expect(indice, `coluna «${coluna}» existe`).toBeGreaterThanOrEqual(0);
  return linha.querySelectorAll("th, td")[indice] as HTMLElement;
}

describe("VisaoDoAno — receita e saldo por mês", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("mostra a receita do mês vinda do Rust sem re-somar extrasCentavos", async () => {
    cenario();
    montar();
    await abrirMesAMes();
    const marco = await linhaDe("Março");
    expect(celulaDaColuna(marco, "Receita").textContent).toMatch(/5\.300,00/);
  });

  it("saldo que sobra aparece em verde", async () => {
    cenario();
    montar();
    await abrirMesAMes();
    const marco = await linhaDe("Março");
    const saldo = celulaDaColuna(marco, "Saldo");
    expect(saldo.textContent).toMatch(/2\.300,00/);
    expect(saldo.querySelector(".text-positive")).not.toBeNull();
  });

  it("saldo que falta aparece em vermelho", async () => {
    cenario();
    montar();
    await abrirMesAMes();
    const abril = await linhaDe("Abril");
    const saldo = celulaDaColuna(abril, "Saldo");
    expect(saldo.textContent).toMatch(/500,00/);
    expect(saldo.querySelector(".text-negative")).not.toBeNull();
    expect(saldo.querySelector(".text-positive")).toBeNull();
  });

  it("saldo zero não é nem verde nem vermelho", async () => {
    cenario();
    montar();
    await abrirMesAMes();
    const maio = await linhaDe("Maio");
    const saldo = celulaDaColuna(maio, "Saldo");
    expect(saldo.textContent).toMatch(/0,00/);
    expect(saldo.querySelector(".text-positive")).toBeNull();
    expect(saldo.querySelector(".text-negative")).toBeNull();
  });

  it("mês com conta sem valor não mostra saldo como apurado", async () => {
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "scan_year_total") {
        return Promise.resolve({
          MAR: { total: 100_000, contas: 3, pendentes: 1, porCategoria: {} },
        });
      }
      if (cmd === "renda_do_ano") {
        return Promise.resolve([
          mesDaRenda(3, { totalCentavos: 800_000 }),
        ]);
      }
      return Promise.resolve(null);
    });

    montar();
    await abrirMesAMes();
    const marco = await linhaDe("Março");
    const saldo = celulaDaColuna(marco, "Saldo");
    expect(saldo.textContent).toContain("—");
    expect(saldo.querySelector(".text-positive")).toBeNull();
  });

  it("mês sem contas ou sem lançamentos não fabrica saldo fictício positivo", async () => {
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "scan_year_total") {
        return Promise.resolve({
          MAR: { total: 100_000, contas: 3, pendentes: 0, porCategoria: {} },
        });
      }
      if (cmd === "renda_do_ano") {
        return Promise.resolve([
          mesDaRenda(1, { totalCentavos: 800_000 }),
          mesDaRenda(3, { totalCentavos: 800_000 }),
        ]);
      }
      return Promise.resolve(null);
    });

    montar();
    await abrirMesAMes();
    const janeiro = await linhaDe("Janeiro");
    const saldo = celulaDaColuna(janeiro, "Saldo");
    expect(saldo.textContent).toContain("—");
    expect(saldo.querySelector(".text-positive")).toBeNull();
  });

  it("o saldo sem valor tem o motivo em texto, não só em aria-label", async () => {
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "scan_year_total") {
        return Promise.resolve({
          MAR: { total: 100_000, contas: 3, pendentes: 1, porCategoria: {} },
        });
      }
      if (cmd === "renda_do_ano") {
        return Promise.resolve([mesDaRenda(3, { totalCentavos: 800_000 })]);
      }
      return Promise.resolve(null);
    });

    montar();
    await abrirMesAMes();
    const marco = await linhaDe("Março");
    const saldo = celulaDaColuna(marco, "Saldo");
    expect(within(saldo).getByText("Saldo incompleto: 1 conta(s) sem valor")).toBeInTheDocument();
  });

  it("a virada do dia refaz os totais do ano", async () => {
    let chamadasScan = 0;
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "scan_year_total") {
        chamadasScan++;
        return Promise.resolve({
          MAR: totalDoMes(100_000),
        });
      }
      if (cmd === "renda_do_ano") return Promise.resolve([]);
      return Promise.resolve(null);
    });

    const qc = criarQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <VisaoDoAno ano="2026" mesSelecionado={undefined} onAbrirMes={() => {}} hoje={new Date(2026, 2, 10)} />
      </QueryClientProvider>,
    );

    await screen.findAllByText(/1\.000,00/);
    expect(chamadasScan).toBe(1);

    rerender(
      <QueryClientProvider client={qc}>
        <VisaoDoAno ano="2026" mesSelecionado={undefined} onAbrirMes={() => {}} hoje={new Date(2026, 2, 11)} />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(chamadasScan).toBe(2));
  });

  it("a virada do dia também invalida [\"renda\", \"ano\"] além de scan_year_total", async () => {
    let chamadasRenda = 0;
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "scan_year_total") return Promise.resolve({ MAR: totalDoMes(100_000) });
      if (cmd === "renda_do_ano") {
        chamadasRenda++;
        return Promise.resolve([]);
      }
      return Promise.resolve(null);
    });

    const qc = criarQueryClient();
    const invalidar = vi.spyOn(qc, "invalidateQueries");
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <VisaoDoAno ano="2026" mesSelecionado={undefined} onAbrirMes={() => {}} hoje={new Date(2026, 2, 10)} />
      </QueryClientProvider>,
    );

    await screen.findAllByText(/1\.000,00/);
    expect(chamadasRenda).toBe(1);

    rerender(
      <QueryClientProvider client={qc}>
        <VisaoDoAno ano="2026" mesSelecionado={undefined} onAbrirMes={() => {}} hoje={new Date(2026, 2, 11)} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["renda", "ano"] });
      expect(chamadasRenda).toBe(2);
    });
  });

  it("mês sem receita conhecida mostra «—» na receita e no saldo, mesmo com despesas", async () => {
    cenario();
    montar();
    await abrirMesAMes();
    const junho = await linhaDe("Junho");
    expect(celulaDaColuna(junho, "Receita").textContent).toBe("—");
    expect(celulaDaColuna(junho, "Saldo").textContent).toBe("—");
  });

  it("mês só com extras (sem base) continua sem receita nem saldo", async () => {
    cenario();
    montar();
    await abrirMesAMes();
    const fevereiro = await linhaDe("Fevereiro");
    expect(celulaDaColuna(fevereiro, "Receita").textContent).toBe("—");
    expect(celulaDaColuna(fevereiro, "Saldo").textContent).toBe("—");
  });

  it("se a renda não puder ser lida, a tabela segue com «—» nas duas colunas", async () => {
    cenario(null);
    montar();
    await abrirMesAMes();
    const marco = await linhaDe("Março");
    expect(celulaDaColuna(marco, "Receita").textContent).toBe("—");
    expect(celulaDaColuna(marco, "Saldo").textContent).toBe("—");
  });

  it("B2-EX-9: falha ao carregar renda_do_ano exibe role=alert e botão para tentar de novo", async () => {
    let deveFalhar = true;
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "scan_year_total") {
        return Promise.resolve({ MAR: totalDoMes(300_000) });
      }
      if (cmd === "renda_do_ano") {
        if (deveFalhar) return Promise.reject(new Error("database is locked"));
        return Promise.resolve(rendaDoAno());
      }
      return Promise.resolve(null);
    });

    montar();
    await abrirMesAMes();

    const alerta = await screen.findByRole("alert", undefined, { timeout: 15_000 });
    expect(alerta.textContent).toMatch(/receita/i);
    deveFalhar = false;
    const botaoTentar = within(alerta).getByRole("button", { name: /tentar/i });
    fireEvent.click(botaoTentar);

    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    const marco = await linhaDe("Março");
    expect(celulaDaColuna(marco, "Receita").textContent).toMatch(/5\.300,00/);
  });

  it("soma rendaExtraCentavos na receita e no saldo quando o mês tem receita-base", async () => {
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "scan_year_total") {
        return Promise.resolve({ MAR: totalDoMes(300_000) });
      }
      if (cmd === "renda_do_ano") {
        return Promise.resolve([
          mesDaRenda(3, {
            contrachequeCentavos: 500_000,
            totalCentavos: 500_000,
            rendaExtraCentavos: 120_000,
            base: "contracheque",
          }),
        ]);
      }
      return Promise.resolve(null);
    });

    montar();
    await abrirMesAMes();
    const marco = await linhaDe("Março");
    expect(celulaDaColuna(marco, "Receita").textContent).toMatch(/6\.200,00/);
    const saldo = celulaDaColuna(marco, "Saldo");
    expect(saldo.textContent).toMatch(/3\.200,00/);
    expect(saldo.querySelector(".text-positive")).not.toBeNull();
  });

  it("mês só com rendaExtraCentavos (sem base) continua mostrando traço na receita e no saldo", async () => {
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "scan_year_total") {
        return Promise.resolve({ FEV: totalDoMes(120_000) });
      }
      if (cmd === "renda_do_ano") {
        return Promise.resolve([
          mesDaRenda(2, {
            totalCentavos: null,
            rendaExtraCentavos: 120_000,
            base: "nenhuma",
          }),
        ]);
      }
      return Promise.resolve(null);
    });

    montar();
    await abrirMesAMes();
    const fevereiro = await linhaDe("Fevereiro");
    expect(celulaDaColuna(fevereiro, "Receita").textContent).toBe("—");
    expect(celulaDaColuna(fevereiro, "Saldo").textContent).toBe("—");
  });
});

const PADRAO_DINHEIRO = /R\$\s?\d|\d{1,3}(\.\d{3})*,\d{2}/;

/** Ano com categorias: Moradia 7.500, Saúde 700, Transporte 500; Março com 1 conta sem valor. */
function cenarioPorCategoria() {
  invokeCommandMock.mockImplementation((cmd: string) => {
    if (cmd === "scan_year_total") {
      return Promise.resolve({
        FEV: { total: 120_000, contas: 2, pendentes: 0, porCategoria: { Moradia: 100_000, Saúde: 20_000 } },
        MAR: { total: 300_000, contas: 3, pendentes: 1, porCategoria: { Moradia: 250_000, Transporte: 50_000 } },
        ABR: { total: 450_000, contas: 2, pendentes: 0, porCategoria: { Moradia: 400_000, Saúde: 50_000 } },
      });
    }
    if (cmd === "renda_do_ano") return Promise.resolve(rendaDoAno());
    return Promise.resolve(null);
  });
}

function montarCom({ mesSelecionado, onAbrirMes = () => {} }: { mesSelecionado?: string; onAbrirMes?: (mes: string) => void } = {}) {
  return render(
    <QueryClientProvider client={criarQueryClient()}>
      <VisaoDoAno ano="2026" mesSelecionado={mesSelecionado} onAbrirMes={onAbrirMes} hoje={HOJE} />
    </QueryClientProvider>,
  );
}

describe("VisaoDoAno — o que a sub-aba Ano mostra e faz", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });
  afterEach(() => {
    act(() => definirOculto(false));
  });

  it("herói mostra só o mês mais caro, em minúscula, sem valor", async () => {
    cenarioPorCategoria();
    montarCom();
    await screen.findByText("Gasto no ano");
    const resumo = screen.getByText(/^média\s/).closest("div.border-b") as HTMLElement;
    expect(resumo.textContent).toMatch(/8\.700,00/);
    expect(resumo.textContent).toMatch(/média\s*R\$\s?2\.900,00\/mês/);
    expect(resumo.textContent).toMatch(/mais caro: abril/);
    expect(resumo.textContent).not.toMatch(/mais caro: abril\s*R\$/);
    expect(resumo.textContent).not.toMatch(/mais caro: Abril/);
  });

  it("mês com conta abre o Extrato dele; mês sem conta não é botão", async () => {
    cenarioPorCategoria();
    const onAbrirMes = vi.fn();
    montarCom({ onAbrirMes });
    await abrirMesAMes();
    await linhaDe("Março");
    fireEvent.click(screen.getByRole("button", { name: "Fevereiro" }));
    expect(onAbrirMes).toHaveBeenCalledWith("FEV");
    expect(screen.queryByRole("button", { name: "Janeiro" })).toBeNull();
    expect(screen.getByText("Janeiro")).toBeInTheDocument();
  });

  it("↑/↓/Home/End andam entre os meses com conta", async () => {
    cenarioPorCategoria();
    montarCom();
    await abrirMesAMes();
    await linhaDe("Março");
    const fevereiro = screen.getByRole("button", { name: "Fevereiro" });
    fevereiro.focus();
    fireEvent.keyDown(fevereiro, { key: "ArrowDown" });
    expect(screen.getByRole("button", { name: "Março" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "End" });
    expect(screen.getByRole("button", { name: "Abril" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Home" });
    expect(fevereiro).toHaveFocus();
    fireEvent.keyDown(fevereiro, { key: "ArrowUp" });
    expect(fevereiro).toHaveFocus();
  });

  it("a apuração separa mês sem lançamento, apurado, com conta sem valor e mês a vir", async () => {
    cenarioPorCategoria();
    montarCom();
    await abrirMesAMes();
    expect(celulaDaColuna(await linhaDe("Janeiro"), "Apuração").textContent).toBe("Sem lançamentos");
    expect(celulaDaColuna(await linhaDe("Fevereiro"), "Apuração").textContent).toBe("Apurado");
    expect(celulaDaColuna(await linhaDe("Março"), "Apuração").textContent).toBe("1 sem valor");
    expect(celulaDaColuna(await linhaDe("Julho"), "Apuração").textContent).toBe("—");
  });

  it("a seta de vs. média tem texto para o leitor de tela", async () => {
    cenarioPorCategoria();
    montarCom();
    await abrirMesAMes();
    const abril = celulaDaColuna(await linhaDe("Abril"), "vs. média");
    expect(abril.querySelector(".sr-only")?.textContent).toMatch(/% .*acima da média/);
    expect(celulaDaColuna(await linhaDe("Janeiro"), "vs. média").textContent).toBe("—");
  });

  it("o rodapé soma o ano e o número de contas", async () => {
    cenarioPorCategoria();
    montarCom();
    await abrirMesAMes();
    const rodape = (await linhaDe("Março")).closest("table")?.querySelector("tfoot") as HTMLElement;
    expect(rodape.textContent).toMatch(/Total.*8\.700,00.*7/);
  });

  it("o mês da tela vem marcado", async () => {
    cenarioPorCategoria();
    montarCom({ mesSelecionado: "MAR" });
    await abrirMesAMes();
    expect(await linhaDe("Março")).toHaveAttribute("aria-current", "date");
    expect(await linhaDe("Abril")).not.toHaveAttribute("aria-current");
  });

  it("enquanto carrega diz que está carregando; na falha mostra o erro", async () => {
    invokeCommandMock.mockImplementation(() => new Promise(() => {}));
    const { unmount } = montarCom();
    expect(await screen.findByRole("status")).toHaveTextContent("Carregando resumo do ano…");
    unmount();

    invokeCommandMock.mockReset();
    invokeCommandMock.mockImplementation((cmd: string) =>
      cmd === "scan_year_total" ? Promise.reject(new Error("disco fora")) : Promise.resolve(null),
    );
    montarCom();
    expect(await screen.findByRole("alert", undefined, { timeout: 15_000 })).toHaveTextContent(/Erro ao carregar o ano/);
  });

  it("com a privacidade ligada nenhum texto mostra dinheiro", async () => {
    cenarioPorCategoria();
    const { container } = montarCom();
    await abrirMesAMes();
    await linhaDe("Março");
    expect(container.textContent).toMatch(PADRAO_DINHEIRO);
    act(() => definirOculto(true));
    expect(container.textContent).not.toMatch(PADRAO_DINHEIRO);
    expect(container.textContent).toContain("••••");
  });
});

describe("VisaoDoAno — gasto do ano por categoria", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("sem conta com valor no ano, nem barra nem cartões: só a frase", async () => {
    invokeCommandMock.mockImplementation((cmd: string) =>
      cmd === "scan_year_total"
        ? Promise.resolve({ JAN: { total: 0, contas: 1, pendentes: 1, porCategoria: {} } })
        : Promise.resolve(null),
    );
    montarCom();
    expect(await screen.findByText("Nenhuma conta com valor neste ano.")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Gasto por categoria" })).toBeNull();
  });

  it("o herói avisa quantos meses têm conta sem valor", async () => {
    cenarioPorCategoria();
    montarCom();
    expect(await screen.findByText("1 mês com conta sem valor")).toBeInTheDocument();
  });

  it("o mês a mês nasce recolhido e o botão abre e fecha a tabela", async () => {
    cenarioPorCategoria();
    montarCom();
    const botao = await screen.findByRole("button", { name: "Ver mês a mês" });
    expect(botao).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("table")).toBeNull();
    expect(document.getElementById(botao.getAttribute("aria-controls") ?? "")).not.toBeNull();
    fireEvent.click(botao);
    expect(botao).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("table")).toBeInTheDocument();
    fireEvent.click(botao);
    expect(screen.queryByRole("table")).toBeNull();
  });

  describe("VisaoDoAno — Estilo 1 (os 12 meses como herói)", () => {
    it("Ano mostra 12 colunas clicáveis que abrem o mês em Contas", async () => {
      cenario();
      const onAbrirMesMock = vi.fn();
      render(
        <QueryClientProvider client={criarQueryClient()}>
          <VisaoDoAno ano="2026" mesSelecionado={undefined} onAbrirMes={onAbrirMesMock} hoje={HOJE} />
        </QueryClientProvider>,
      );

      const regiao = await screen.findByRole("region", { name: "Gastos mês a mês" });
      const botoes = within(regiao).getAllByRole("button");
      expect(botoes).toHaveLength(12);

      const botaoMarco = botoes.find((b) => b.getAttribute("data-mes") === "MAR");
      expect(botaoMarco).toBeDefined();
      fireEvent.click(botaoMarco!);
      expect(onAbrirMesMock).toHaveBeenCalledWith("MAR");
    });

    it("mês de maior gasto, mês atual e futuros se distinguem por atributo acessível", async () => {
      cenario();
      render(
        <QueryClientProvider client={criarQueryClient()}>
          <VisaoDoAno ano="2026" mesSelecionado={undefined} onAbrirMes={() => {}} hoje={HOJE} />
        </QueryClientProvider>,
      );

      const regiao = await screen.findByRole("region", { name: "Gastos mês a mês" });
      const botoes = within(regiao).getAllByRole("button");
      expect(botoes).toHaveLength(12);

      // No cenário: ABR tem 450_000 (o maior)
      const botaoAbril = botoes.find((b) => b.getAttribute("data-mes") === "ABR");
      expect(botaoAbril?.getAttribute("data-maior-gasto") || botaoAbril?.getAttribute("data-pico")).toBe("true");

      // HOJE é junho/2026 (HOJE = new Date(2026, 5, 15))
      const botaoJunho = botoes.find((b) => b.getAttribute("data-mes") === "JUN");
      expect(botaoJunho?.getAttribute("data-mes-atual") || botaoJunho?.getAttribute("aria-current")).toBeTruthy();

      // Julho a Dezembro são meses futuros
      const botaoJulho = botoes.find((b) => b.getAttribute("data-mes") === "JUL");
      expect(botaoJulho?.getAttribute("data-futuro")).toBe("true");
    });

    it("categorias em lista com valor", async () => {
      cenarioPorCategoria();
      montarCom();
      const lista = await screen.findByRole("list", { name: "Gasto por categoria" });
      const itens = within(lista).getAllByRole("listitem");
      expect(itens).toHaveLength(3);

      expect(within(itens[0]).getByText("Moradia")).toBeInTheDocument();
      expect(itens[0].textContent).toMatch(/7\.500,00/);

      expect(within(itens[1]).getByText("Saúde")).toBeInTheDocument();
      expect(itens[1].textContent).toMatch(/700,00/);

      expect(within(itens[2]).getByText("Transporte")).toBeInTheDocument();
      expect(itens[2].textContent).toMatch(/500,00/);
    });

    it("tabela de 7 colunas só atrás de Ver mês a mês", async () => {
      cenario();
      montar();

      expect(screen.queryByRole("table")).toBeNull();

      const botao = await screen.findByRole("button", { name: "Ver mês a mês" });
      fireEvent.click(botao);

      const tabela = await screen.findByRole("table");
      const cabecalhos = within(tabela).getAllByRole("columnheader");
      expect(cabecalhos).toHaveLength(7);
      expect(cabecalhos.map((c) => c.textContent?.trim())).toEqual([
        "Mês",
        "Total",
        "Receita",
        "Saldo",
        "vs. média",
        "Contas",
        "Apuração",
      ]);
    });

    it("INT-EX-S6: tabela mês a mês declara scope=col nos cabeçalhos e scope=row em cada mês e Total", async () => {
      cenario();
      montar();
      await abrirMesAMes();

      const tabela = await screen.findByRole("table");
      const colunas = within(tabela).getAllByRole("columnheader");
      expect(colunas).toHaveLength(7);
      for (const col of colunas) {
        expect(col).toHaveAttribute("scope", "col");
      }

      const linhasCabecalho = within(tabela).getAllByRole("rowheader");
      expect(linhasCabecalho).toHaveLength(13);
      for (const th of linhasCabecalho) {
        expect(th).toHaveAttribute("scope", "row");
      }
      expect(linhasCabecalho[12]).toHaveTextContent("Total");
    });

    it("INT-EX-S7: herói Gasto no ano não aplica aria-label em div genérico", async () => {
      cenario();
      const { container } = montar();
      const rotulo = await screen.findByText("Gasto no ano");
      expect(rotulo).toHaveClass("sr-only");
      expect(container.querySelector('div[aria-label="Gasto no ano"]')).toBeNull();
    });

    it("INT-EX-S9: botão de mês na tabela inclui classes min-h-6 e py-0.5", async () => {
      cenario();
      montar();
      await abrirMesAMes();
      const btnFevereiro = await screen.findByRole("button", { name: "Fevereiro" });
      expect(btnFevereiro.className).toContain("min-h-6");
      expect(btnFevereiro.className).toContain("py-0.5");
    });

    it("INT-EX-S10: sr-only e Ver mês a mês ficam ocultos durante loading e erro", async () => {
      invokeCommandMock.mockImplementation(() => new Promise(() => {}));
      const { unmount } = montar();
      expect(await screen.findByRole("status")).toHaveTextContent("Carregando resumo do ano…");
      expect(screen.queryByText(/Resumo do ano/)).toBeNull();
      expect(screen.queryByRole("button", { name: "Ver mês a mês" })).toBeNull();
      unmount();

      invokeCommandMock.mockReset();
      invokeCommandMock.mockImplementation((cmd: string) =>
        cmd === "scan_year_total" ? Promise.reject(new Error("disco fora")) : Promise.resolve(null),
      );
      montar();
      expect(await screen.findByRole("alert", undefined, { timeout: 15_000 })).toHaveTextContent(/Erro ao carregar o ano/);
      expect(screen.queryByText(/Resumo do ano/)).toBeNull();
      expect(screen.queryByRole("button", { name: "Ver mês a mês" })).toBeNull();
    });

    it("INT-EX-S10: Tentar de novo na falha de renda_do_ano expõe aria-disabled e aria-busy enquanto recarrega", async () => {
      let resolverRenda!: (v: unknown) => void;
      let modo: "falhar" | "travar" = "falhar";
      let chamadasRenda = 0;
      invokeCommandMock.mockImplementation((cmd: string) => {
        if (cmd === "scan_year_total") return Promise.resolve({ MAR: totalDoMes(300_000) });
        if (cmd === "renda_do_ano") {
          chamadasRenda++;
          if (modo === "falhar") return Promise.reject(new Error("database is locked"));
          return new Promise((r) => {
            resolverRenda = r;
          });
        }
        return Promise.resolve(null);
      });

      montar();
      await abrirMesAMes();

      const alerta = await screen.findByRole("alert", undefined, { timeout: 15_000 });
      expect(alerta).toHaveTextContent(/O banco está ocupado/);
      const btnTentar = within(alerta).getByRole("button", { name: "Tentar de novo" });
      modo = "travar";
      const chamadasAntes = chamadasRenda;
      fireEvent.click(btnTentar);

      await waitFor(() => {
        expect(btnTentar).toHaveAttribute("aria-disabled", "true");
        expect(btnTentar).toHaveAttribute("aria-busy", "true");
      });
      expect(alerta).toHaveTextContent(/O banco está ocupado/);
      fireEvent.click(btnTentar);
      expect(chamadasRenda).toBe(chamadasAntes + 1);

      await act(async () => resolverRenda(rendaDoAno()));
    });

    it("INT-EX-S11: ←/→/Home/End navegam entre as 12 barras de mês em Gastos mês a mês", async () => {
      cenario();
      montar();
      const regiao = await screen.findByRole("region", { name: "Gastos mês a mês" });
      const botoes = within(regiao).getAllByRole("button");
      expect(botoes).toHaveLength(12);

      botoes[0].focus();
      expect(botoes[0]).toHaveFocus();

      fireEvent.keyDown(botoes[0], { key: "ArrowRight" });
      expect(botoes[1]).toHaveFocus();

      fireEvent.keyDown(botoes[1], { key: "End" });
      expect(botoes[11]).toHaveFocus();

      fireEvent.keyDown(botoes[11], { key: "ArrowRight" });
      expect(botoes[11]).toHaveFocus();

      fireEvent.keyDown(botoes[11], { key: "ArrowLeft" });
      expect(botoes[10]).toHaveFocus();

      fireEvent.keyDown(botoes[10], { key: "Home" });
      expect(botoes[0]).toHaveFocus();

      fireEvent.keyDown(botoes[0], { key: "ArrowLeft" });
      expect(botoes[0]).toHaveFocus();
    });
  });
});
