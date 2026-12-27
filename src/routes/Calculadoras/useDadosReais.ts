import { useEffect, useMemo, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useScanMonth, useScanPeriodoAtualEm, useScanYearTotal } from "@/hooks/useScan";
import { useHoje } from "@/hooks/useHoje";
import { usePortfolioListar } from "@/hooks/usePortfolio";
import { calcularPatrimonio } from "@/lib/patrimonio";
import { mediaUltimos12MesesCentavos, resumoPendente, type MediaDeMeses } from "@/lib/contas";
import { formatCentavos, formatCentavosInput } from "@/lib/format";

const DICA_PATRIMONIO_REAL = "pré-preenchido com o Patrimônio Consolidado";
const DICA_PATRIMONIO_AUSENTE = "começa em 0 — o Patrimônio Consolidado ainda não chegou";

/** Campo "Patrimônio atual": o texto inicial e a dica que diz de onde ele veio. */
interface PatrimonioPreenchido {
  padrao: string;
  dica: string;
}

/**
 * Patrimônio real (`usePatrimonioAtualCentavos`) → valor inicial do campo.
 * Só um patrimônio ≥ 0 entra como está. Negativo (contas a pagar maiores que
 * a carteira) ou ainda sem dado começa em 0, com a dica dizendo o porquê:
 * o campo não aceita sinal de menos, e um negativo ali deixava a calculadora
 * travada em "Preencha os campos". Quando o valor real chega, substitui o 0
 * — a menos que o usuário já tenha digitado (`useCampo`).
 */
export function patrimonioPreenchido(centavos: number | null): PatrimonioPreenchido {
  if (centavos == null) return { padrao: "0", dica: DICA_PATRIMONIO_AUSENTE };
  if (centavos < 0) {
    return {
      padrao: "0",
      dica: `começa em 0 — o Patrimônio Consolidado está negativo (${formatCentavos(centavos)}): as contas a pagar passam a carteira`,
    };
  }
  return { padrao: formatCentavosInput(centavos), dica: DICA_PATRIMONIO_REAL };
}
export const DICA_GASTO_AUSENTE = "informe o valor — a média dos últimos 12 meses ainda não chegou";

/** "média dos últimos 12 meses (N meses com contas)" — N = meses que entraram na média. */
export function dicaGastoMedio(meses: number): string {
  return `pré-preenchido com a média dos últimos 12 meses (${meses} ${meses === 1 ? "mês" : "meses"} com contas)`;
}

/**
 * Patrimônio atual em centavos — a mesma conta do card "Patrimônio
 * Consolidado" da Visão Geral (`calcularPatrimonio`), com o mesmo cache de
 * `scan_month` e `portfolio_listar`. `null` enquanto carrega: o campo
 * nunca é pré-preenchido com um 0 fabricado.
 */
export function usePatrimonioAtualCentavos(): number | null {
  const hoje = useHoje();
  const { ano, mes, isLoading: buscandoPeriodo, erro: erroPeriodo } = useScanPeriodoAtualEm(hoje);
  const temPeriodo = ano !== undefined && mes !== undefined;
  const contas = useScanMonth(ano, mes);
  const portfolio = usePortfolioListar();
  const carregando = buscandoPeriodo || portfolio.isLoading || (temPeriodo && contas.isLoading);

  return useMemo(() => {
    // decisão B-CALC-11/B-CALC-17 de 18/11/2026: só usa Carteira sem contas pendentes quando scan_list_years está legitimamente vazio (sem erro)
    if (carregando || !portfolio.data || erroPeriodo) return null;
    if (temPeriodo && (!contas.data || contas.isError)) return null;
    const pendenteCentavos = temPeriodo && contas.data ? resumoPendente(contas.data, hoje).centavos : 0;
    return calcularPatrimonio(portfolio.data, pendenteCentavos).totalCentavos;
  }, [carregando, erroPeriodo, temPeriodo, contas.data, contas.isError, portfolio.data, hoje]);
}

export interface GastoMedio12Meses {
  /** Alguma varredura necessária ainda não respondeu: o campo espera, sem valor inventado. */
  carregando: boolean;
  /** `null` sem nenhum mês com valor na janela (ou se a varredura falhou). */
  media: MediaDeMeses | null;
}

/**
 * Gasto médio dos 12 meses encerrados no mês mais recente (ele incluso),
 * igual a `gasto_medio_12m_centavos` da `vw_calculadora_premissas_mensal`.
 * Vem da varredura viva (`scan_year_total`), não da view: a view lê
 * `contas_historico`, snapshot materializado sob demanda, que congela o mês
 * corrente e diverge do Extrato. O ano atual reaproveita o cache da Visão do
 * Ano; o anterior só é varrido se a janela cruza a virada e o ano existe.
 */
export function useGastoMedio12Meses(): GastoMedio12Meses {
  const hoje = useHoje();
  const cliente = useQueryClient();
  const diaAtual = hoje.toDateString();
  const diaAnterior = useRef(diaAtual);

  // decisão B-CALC-11 de 18/11/2026: invalidar scan_year_total na virada de meia-noite
  useEffect(() => {
    if (diaAnterior.current !== diaAtual) {
      diaAnterior.current = diaAtual;
      void cliente.invalidateQueries({ queryKey: ["scan", "year-total"] });
    }
  }, [diaAtual, cliente]);

  const { ano, mes, anos, isLoading, erro } = useScanPeriodoAtualEm(hoje);
  const anoAnterior = ano !== undefined ? String(Number(ano) - 1) : undefined;
  const cruzaAVirada = mes !== undefined && mes.toUpperCase() !== "DEZ";
  const usarAnterior = cruzaAVirada && anoAnterior !== undefined && anos.includes(anoAnterior);
  const atual = useScanYearTotal(ano);
  const anterior = useScanYearTotal(usarAnterior ? anoAnterior : undefined);
  const carregando = isLoading || atual.isLoading || (usarAnterior && anterior.isLoading);
  const falhou = erro != null || atual.isError || (usarAnterior && anterior.isError);

  const media = useMemo(() => {
    // decisão B-CALC-11 de 18/11/2026: se qualquer ano da janela falhou, devolver null (não fabricar média parcial)
    if (carregando || falhou || mes === undefined || !atual.data || (usarAnterior && !anterior.data)) return null;
    return mediaUltimos12MesesCentavos(mes, atual.data, usarAnterior ? anterior.data : undefined);
  }, [carregando, falhou, mes, atual.data, anterior.data, usarAnterior]);
  return { carregando, media };
}
