import { useQuery } from "@tanstack/react-query";
import type { PontoTaxa } from "@/lib/moedas";
import { invokeCommand } from "@/lib/tauri";

/** Espelha `conversor::TaxaConversor` — `taxaBrlNanos` = BRL × 10⁹ por unidade. */
interface TaxaConversor {
  taxaBrlNanos: number;
  fonteNome: string;
  fonteUrl: string;
}

export interface ConversorTaxas {
  taxas: Record<string, TaxaConversor>;
  obtidoEm: string;
}

/** Espelha `conversor::periodo::Periodo`: janela em dias corridos a partir da cotação mais recente. */
export type PeriodoCambio = "30d" | "6m" | "1a" | "tudo";

/** Espelha `conversor::HistoricoMoeda`. */
export interface HistoricoMoeda {
  moeda: string;
  /** Só os dias dentro da janela do período, do mais antigo ao mais recente. */
  pontos: PontoTaxa[];
  /** `AAAA-MM-DD` do primeiro ponto quando o histórico começa depois do início da janela. */
  historicoDesde: string | null;
  fonteNome: string;
  fonteUrl: string;
}

/** O backend guarda em disco por dia útil; aqui só evita reler a cada tecla. */
const VALIDADE_CAMBIO_MS = 60 * 60 * 1000;

/** Cotação atual de todas as moedas (PTAX + AwesomeAPI), uma leva por sessão. */
export function useConversorTaxas() {
  return useQuery({
    queryKey: ["conversor", "taxas"],
    queryFn: () => invokeCommand<ConversorTaxas>("conversor_taxas"),
    staleTime: VALIDADE_CAMBIO_MS,
    gcTime: VALIDADE_CAMBIO_MS,
    retry: false,
  });
}

/**
 * Série de uma moeda contra o real no período (30 dias pelo cache do dia;
 * além disso, pelo histórico do banco) — só das duas selecionadas, nunca do
 * catálogo inteiro. BRL não pede nada (vale 1 em todo dia).
 */
export function useConversorHistorico(moeda: string, periodo: PeriodoCambio = "30d") {
  const codigo = moeda.toUpperCase();
  return useQuery({
    queryKey: ["conversor", "historico", codigo, periodo],
    queryFn: () => invokeCommand<HistoricoMoeda>("conversor_historico", { moeda: codigo, periodo }),
    enabled: codigo !== "BRL",
    staleTime: VALIDADE_CAMBIO_MS,
    gcTime: VALIDADE_CAMBIO_MS,
    retry: false,
  });
}
