import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { formatCentavos } from "@/lib/format";
import type { SugestaoAporteResultado } from "@/types/domain";
import { FaixaResumo, type FaixaResumoProps } from "./FaixaResumo";

function sugestao(extra: Partial<SugestaoAporteResultado> = {}): SugestaoAporteResultado {
  return {
    classes: [],
    classePrioritaria: "Renda Fixa",
    valorSugeridoCentavos: 150_000,
    ...extra,
  };
}

const CONTA_PADRAO = {
  mes: "NOV",
  receitaCentavos: 6_200_00,
  contasCentavos: 4_350_00,
  saldoNaContaCentavos: 2_700_00,
  rotuloBaseReceita: "do contracheque de pagamento",
  aportadoCentavos: 500_00,
  erroAportado: false,
};

const naTela = (centavos: number) => formatCentavos(centavos).replace(/ /g, " ");

function renderizar(props: Partial<FaixaResumoProps> = {}) {
  const padrao: FaixaResumoProps = {
    totalCentavos: 8_179_000,
    liquidoCentavos: 8_179_000,
    lucroCentavosBrl: 679_000,
    retornoBp: 800,
    carregandoPatrimonio: false,
    capacidadeAporteCentavos: 150_000,
    sugestao: sugestao(),
    carregandoAporte: false,
    onRegistrarAporte: vi.fn(),
    contaDaSobra: CONTA_PADRAO,
  };

  return render(
    <MemoryRouter>
      <FaixaResumo {...padrao} {...props} />
    </MemoryRouter>,
  );
}

describe("FaixaResumo (modelo 2 · faixa única)", () => {
  describe("Metade esquerda · Quanto tenho", () => {
    it("mostra dinheiro na conta agora no número grande e patrimônio investido na linha menor", () => {
      renderizar();
      expect(screen.getByText("Quanto tenho")).toBeInTheDocument();
      expect(screen.getByText("R$ 2.700,00")).toBeInTheDocument();
      expect(screen.getByText(/na conta agora.*do contracheque de pagamento/)).toBeInTheDocument();
      expect(screen.getByText("Investido:")).toBeInTheDocument();
      expect(screen.getByText("R$ 81.790,00")).toBeInTheDocument();
      expect(screen.getByText("+8,0% no total")).toHaveClass("text-positive");
    });

    it("saldo negativo na conta usa text-negative no número grande", () => {
      renderizar({
        contaDaSobra: { ...CONTA_PADRAO, saldoNaContaCentavos: -150_00 },
      });
      expect(screen.getByText("-R$ 150,00")).toHaveClass("text-negative");
    });

    it("sem receita mostra link para Orçamentos e mantém patrimônio investido na linha menor", () => {
      renderizar({
        contaDaSobra: { ...CONTA_PADRAO, receitaCentavos: null, saldoNaContaCentavos: null },
      });
      expect(screen.getByText(/Configure a receita em/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Orçamentos" })).toBeInTheDocument();
      expect(screen.getByText("Investido:")).toBeInTheDocument();
      expect(screen.getByText("R$ 81.790,00")).toBeInTheDocument();
    });

    it("enquanto capacidade de aporte carrega, não exibe mensagem falsa de configurar receita em Orçamentos", () => {
      renderizar({
        carregandoPatrimonio: false,
        carregandoAporte: true,
        capacidadeAporteCentavos: null,
        contaDaSobra: { ...CONTA_PADRAO, receitaCentavos: null, saldoNaContaCentavos: null },
      });
      expect(screen.queryByText(/Configure a receita em/)).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Orçamentos" })).not.toBeInTheDocument();
    });

    it("retorno negativo usa text-negative", () => {
      renderizar({
        lucroCentavosBrl: -200_000,
        retornoBp: -250,
      });
      expect(screen.getByText("-2,5% no total")).toHaveClass("text-negative");
    });

    it("retorno zero usa text-fg-muted", () => {
      renderizar({
        lucroCentavosBrl: 0,
        retornoBp: 0,
      });
      expect(screen.getByText("0,0% no total")).toHaveClass("text-fg-muted");
    });

    it("sem custo/retorno exibe 'Sem cotação'", () => {
      renderizar({ retornoBp: null });
      expect(screen.getByText("Sem cotação")).toBeInTheDocument();
    });

    it("retornoBp null com semCotacao 0 não mostra Sem cotação", () => {
      renderizar({ retornoBp: null, semCotacao: 0 });
      expect(screen.queryByText("Sem cotação")).not.toBeInTheDocument();
    });

    it("retornoBp null com semCotacao 2 mostra Sem cotação", () => {
      renderizar({ retornoBp: null, semCotacao: 2 });
      expect(screen.getByText("Sem cotação")).toBeInTheDocument();
    });

    it("quando líquido difere do bruto, inclui sr-only e title com detalhe de IR e custódia", () => {
      renderizar({
        totalCentavos: 8_500_000,
        liquidoCentavos: 8_179_000,
      });
      expect(
        screen.getByText(/bruto R\$ 85.000,00, IR e custódia R\$ 3.210,00/),
      ).toHaveClass("sr-only");
    });

    it("carregando exibe traços visuais, texto sr-only e aria-busy", () => {
      const { container } = renderizar({ carregandoPatrimonio: true });
      const tracos = screen.getAllByText("—");
      expect(tracos.length).toBeGreaterThanOrEqual(1);
      const textosCarregando = screen.getAllByText("Carregando…");
      expect(textosCarregando.some((el) => el.classList.contains("sr-only"))).toBe(true);
      expect(container.querySelectorAll('[aria-busy="true"]').length).toBeGreaterThanOrEqual(1);
    });
  });

  describe("Metade direita · Sobra do mês e cinco estados", () => {
    // 1. Carregando
    it("estado 1 · carregando exibe traço visual, texto sr-only e aria-busy", () => {
      const { container } = renderizar({ carregandoAporte: true });
      expect(screen.getByText("Sobra do mês")).toBeInTheDocument();
      const tracos = screen.getAllByText("—");
      expect(tracos.length).toBeGreaterThanOrEqual(1);
      expect(container.querySelectorAll('[aria-busy="true"]').length).toBeGreaterThanOrEqual(1);
      expect(screen.queryByRole("button", { name: /Registrar aporte/ })).not.toBeInTheDocument();
    });

    // 2. Sem receita
    it("estado 2 · sem receita mostra link para Orçamentos", () => {
      renderizar({ capacidadeAporteCentavos: null, sugestao: undefined });
      expect(screen.getByText(/Defina a receita em/)).toBeInTheDocument();
      expect(screen.getByText(/para ver a sobra\./)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Orçamentos" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Registrar aporte/ })).not.toBeInTheDocument();
    });

    // 3. Sobra menor ou igual a zero
    it.each([0, -200_00])("estado 3 · sobra menor ou igual a zero (%i) não tem botão cta e mostra conta", (sobra) => {
      renderizar({
        capacidadeAporteCentavos: sobra,
        sugestao: undefined,
        contaDaSobra: { ...CONTA_PADRAO, receitaCentavos: 3_000_00, contasCentavos: 3_200_00, aportadoCentavos: 0 },
      });
      const elementos = screen.getAllByText(naTela(sobra));
      expect(elementos.length).toBeGreaterThanOrEqual(1);
      if (sobra < 0) {
        expect(elementos[0]).toHaveClass("text-negative");
      }
      expect(screen.queryByRole("button", { name: /Registrar aporte/ })).not.toBeInTheDocument();
      const linha = screen.getByText(/Novembro/);
      expect(linha.textContent).toContain("3.000,00");
      expect(screen.getByText(new RegExp(`contas.*3\\.200,00`))).toBeInTheDocument();
    });

    // 4. Carteira na meta com sobra positiva
    it("estado 4 · carteira na meta com sobra positiva mostra botão 'Registrar aporte' sem classe", () => {
      const onRegistrarAporte = vi.fn();
      renderizar({
        capacidadeAporteCentavos: 500_00,
        sugestao: sugestao({ classePrioritaria: null, valorSugeridoCentavos: null }),
        onRegistrarAporte,
      });
      expect(screen.getByText(naTela(500_00))).toBeInTheDocument();
      const btn = screen.getByRole("button", { name: "Registrar aporte" });
      expect(btn).toBeInTheDocument();
      expect(btn).toHaveClass("bg-cta");
      fireEvent.click(btn);
      expect(onRegistrarAporte).toHaveBeenCalledWith("acao");
    });

    // 5. Com sugestão de aporte
    it("estado 5 · com sugestão mostra botão 'Registrar aporte em <classe>' e chama callback", () => {
      const onRegistrarAporte = vi.fn();
      renderizar({
        capacidadeAporteCentavos: 150_000,
        sugestao: sugestao({ classePrioritaria: "Renda Fixa", valorSugeridoCentavos: 150_000 }),
        onRegistrarAporte,
      });
      expect(screen.getByText(naTela(150_000))).toBeInTheDocument();
      const btn = screen.getByRole("button", { name: "Registrar aporte em Renda Fixa" });
      expect(btn).toBeInTheDocument();
      expect(btn).toHaveClass("bg-cta");
      fireEvent.click(btn);
      expect(onRegistrarAporte).toHaveBeenCalledWith("tesouro_direto");
    });

    // Erros únicos
    it("erro de cálculo exibe role='alert' e botão 'Tentar de novo'", () => {
      const onTentar = vi.fn();
      renderizar({ erroAporte: true, onTentarDeNovoAporte: onTentar });
      expect(screen.getByRole("alert")).toHaveTextContent("Não foi possível calcular o aporte.");
      const btn = screen.getByRole("button", { name: "Tentar de novo" });
      fireEvent.click(btn);
      expect(onTentar).toHaveBeenCalledTimes(1);
    });

    it("erro ao ler o aportado exibe role='alert' e botão 'Tentar de novo'", () => {
      const onTentar = vi.fn();
      renderizar({
        capacidadeAporteCentavos: null,
        contaDaSobra: { ...CONTA_PADRAO, erroAportado: true },
        onTentarDeNovoAporte: onTentar,
      });
      expect(screen.getByRole("alert")).toHaveTextContent("Não foi possível ler o que já foi aportado neste mês.");
      expect(screen.queryByText(/Defina a receita em/)).not.toBeInTheDocument();
      const btn = screen.getByRole("button", { name: "Tentar de novo" });
      fireEvent.click(btn);
      expect(onTentar).toHaveBeenCalledTimes(1);
    });

    it("aviso de falta de câmbio é anunciado com role='status'", () => {
      renderizar({
        contaDaSobra: { ...CONTA_PADRAO, aportesSemCambio: 1 },
      });
      expect(screen.getByRole("status")).toHaveTextContent("falta o câmbio");
    });

    it("avisa quando um ou mais aportes em dólar ficaram fora da conta por falta de câmbio (singular e plural)", () => {
      const { unmount } = renderizar({
        contaDaSobra: { ...CONTA_PADRAO, aportesSemCambio: 1 },
      });
      expect(
        screen.getByText("1 ativo em dólar com aporte no mês ficou fora da conta: falta o câmbio. Atualize as cotações."),
      ).toBeInTheDocument();
      unmount();
      renderizar({
        contaDaSobra: { ...CONTA_PADRAO, aportesSemCambio: 2 },
      });
      expect(
        screen.getByText("2 ativos em dólar com aporte no mês ficaram fora da conta: falta o câmbio. Atualize as cotações."),
      ).toBeInTheDocument();
    });

    it("conta da sobra mostra a sobra já abatida, o mês e as três parcelas que a formaram", () => {
      renderizar({
        capacidadeAporteCentavos: 1_350_00,
        sugestao: sugestao({ valorSugeridoCentavos: 900_00 }),
        contaDaSobra: CONTA_PADRAO,
      });
      expect(screen.getByText(naTela(1_350_00))).toBeInTheDocument();
      const linhaMes = screen.getByText(/Novembro/);
      expect(linhaMes.textContent).toContain(`receita ${formatCentavos(6_200_00)}`);
      expect(screen.getByText(/− contas/).textContent).toContain(`contas ${formatCentavos(4_350_00)}`);
      expect(screen.getByText(/− já aportado/).textContent).toContain(`já aportado ${formatCentavos(500_00)}`);
    });

    it("INT-CAR-P10 · botões inline 'Orçamentos' têm underline permanente e 'Tentar de novo' sinaliza refetch em voo", () => {
      const { unmount } = renderizar({
        capacidadeAporteCentavos: null,
        sugestao: undefined,
        contaDaSobra: { ...CONTA_PADRAO, receitaCentavos: null, saldoNaContaCentavos: null },
      });
      const botoesOrcamentos = screen.getAllByRole("button", { name: "Orçamentos" });
      expect(botoesOrcamentos).toHaveLength(2);
      for (const botao of botoesOrcamentos) {
        expect(botao).toHaveClass("underline");
      }
      unmount();

      const onTentar = vi.fn();
      renderizar({
        erroAporte: true,
        onTentarDeNovoAporte: onTentar,
        tentandoDeNovoAporte: true,
      });
      const btnTentando = screen.getByRole("button", { name: "Tentando…" });
      expect(btnTentando).toHaveAttribute("aria-busy", "true");
      expect(btnTentando).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(btnTentando);
      expect(onTentar).not.toHaveBeenCalled();
    });
  });
});
