import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { ORDEM_MESES } from "@/lib/format";
import { calcularCapacidadeAporte, somarPagas, somarRealizado } from "@/lib/orcamento";
import { useHoje } from "./useHoje";
import { useOrcamentoRead } from "./useOrcamento";
import { usePortfolioAportadoNoMes } from "./usePortfolio";
import { rotuloDaBase, useReceitaDoMes } from "./useRenda";
import { useScanMonth, useScanPeriodoAtual } from "./useScan";

// Referência estável pra quando a query ainda não tem dado — `?? []` cria um
// array novo a cada render e invalida qualquer memoização/comparação por
// referência rio abaixo. `never[]` é atribuível a qualquer `T[]` (arrays são
// covariantes em TS), então serve como "vazio" genérico sem precisar de um
// tipo por chamador.
const ARRAY_VAZIO: never[] = [];

export interface CapacidadeAporteMesAtual {
  /** `null` sem receita mensal configurada em Orçamentos — nunca 0 fabricado. */
  capacidadeAporteCentavos: number | null;
  /** Dinheiro na conta agora: receita já recebida − contas pagas − já aportado no mês. */
  saldoNaContaCentavos: number | null;
  /** As parcelas da conta: sobra = receita − contas − já aportado. */
  receitaCentavos: number | null;
  contasCentavos: number;
  contasPagasCentavos: number;
  /** `null` enquanto carrega ou se a leitura falhar: a sobra não finge que nada foi aportado. */
  aportadoCentavos: number | null;
  /** Ativos em dólar com aporte no mês que ficaram fora do aportado por falta de câmbio. */
  aportesSemCambio: number;
  /** A leitura do aportado falhou: a tela diz isso em vez de pedir a receita. */
  erroAportado: boolean;
  refazerAportado: () => void;
  /** Mês da conta, o mesmo da Visão Geral (sigla, «NOV»). */
  ano: string | undefined;
  mes: string | undefined;
  carregando: boolean;
  /** Rótulo da base da receita («do contracheque de pagamento», etc.), para não fingir exatidão. */
  rotuloBaseReceita: string | null;
}

/**
 * Mesma wiring de "Capacidade de Aporte Estimada" de `VisaoGeral.tsx`: ano/mês
 * mais recente disponível no scan, receita prevista menos o total (pago +
 * pendente) do mês — a projeção do mês fechado, não uma foto de agora — e, só na Carteira, menos o que já foi aportado no mês (S-CAR-1).
 * Extraído pra ser reaproveitado pelo motor de sugestão de aportes da
 * Carteira sem duplicar a wiring de scan+orçamento à mão.
 *
 * Refatorado para usar `useScanPeriodoAtual()` em vez de dois `useState` +
 * dois `useEffect` — elimina a cascata de setState-em-effect que o padrão
 * anterior provocava.
 */
export function useCapacidadeAporteMesAtual(): CapacidadeAporteMesAtual {
  const periodo = useScanPeriodoAtual();
  const { ano, mes } = periodo;

  const contasQuery = useScanMonth(ano, mes);
  const orcamentoQuery = useOrcamentoRead();
  const hoje = useHoje();
  const queryClient = useQueryClient();

  // `renda_do_ano` usa a data do Rust para decidir se a receita prevista ainda vale, e `["scan"]`
  // inclui `years`, `months` e `month` para refletir viradas de mês/ano. Com o app aberto de um
  // dia para o outro, a virada relê as três parcelas juntas (mesmo padrão de `useVisaoGeral`).
  const dia = hoje.toDateString();
  const diaVisto = useRef(dia);
  useEffect(() => {
    if (diaVisto.current === dia) return;
    diaVisto.current = dia;
    void queryClient.invalidateQueries({ queryKey: ["renda", "ano"] });
    void queryClient.invalidateQueries({ queryKey: ["scan"] });
    void queryClient.invalidateQueries({ queryKey: ["portfolio", "aportado"] });
  }, [dia, queryClient]);

  const contas = contasQuery.data ?? ARRAY_VAZIO;

  // Metas não entram no total — só depende das contas do mês, então não
  // recalcula quando uma meta muda e não monta o comparativo à toa.
  const totalRealizado = useMemo(() => somarRealizado(contas, hoje), [contas, hoje]);
  const totalPago = useMemo(() => somarPagas(contas, hoje), [contas, hoje]);

  const receitaDoMes = useReceitaDoMes(ano, mes, orcamentoQuery.data?.receitaMensalPrevista ?? null);
  const receitaCentavos = receitaDoMes.receitaComRendaExtraCentavos;
  const sobraAntesDoAporte = calcularCapacidadeAporte(receitaCentavos, totalRealizado);

  const indiceDoMes = mes ? ORDEM_MESES.indexOf(mes as (typeof ORDEM_MESES)[number]) : -1;
  const mesNumero = indiceDoMes >= 0 ? String(indiceDoMes + 1).padStart(2, "0") : undefined;
  const aportadoQuery = usePortfolioAportadoNoMes(ano, mesNumero);
  const aportadoCentavos = aportadoQuery.data?.totalCentavos ?? null;

  const saldoNaContaCentavos =
    receitaCentavos == null || aportadoCentavos == null
      ? null
      : receitaCentavos - totalPago - aportadoCentavos;
  const rotuloBase = rotuloDaBase(receitaDoMes.base);
  const rotuloBaseReceita = rotuloBase ?? (receitaCentavos != null ? "prevista" : null);

  return {
    capacidadeAporteCentavos:
      sobraAntesDoAporte == null || aportadoCentavos == null ? null : sobraAntesDoAporte - aportadoCentavos,
    saldoNaContaCentavos,
    receitaCentavos,
    contasCentavos: totalRealizado,
    contasPagasCentavos: totalPago,
    aportadoCentavos,
    aportesSemCambio: aportadoQuery.data?.ativosSemCambio ?? 0,
    erroAportado: aportadoQuery.isError,
    refazerAportado: aportadoQuery.refetch,
    ano,
    mes,
    carregando:
      periodo.isLoading ||
      contasQuery.isLoading ||
      orcamentoQuery.isLoading ||
      receitaDoMes.carregando ||
      aportadoQuery.isLoading,
    rotuloBaseReceita,
  };
}
