import type { SerieGrafico } from "@/components/charts/GraficoSimulacao";
import { formatCentavos, formatVencimento } from "@/lib/format";
import type { JurosCompostosResultado, TaxaReferencia, TaxasReferencia } from "@/types/calculadoras";

/**
 * Séries do gráfico de Juros Compostos. A cor segue a entidade (paleta
 * `--color-serie-1..5`); Saldo e "Você aportou" vêm ligadas, as outras o
 * usuário liga na legenda. Poupança e CDI só existem com a taxa oficial do
 * dia — sem ela, a série fica indisponível com o motivo, nunca em zero.
 */
export const ID_SERIE = {
  saldo: "saldo",
  aportado: "aportado",
  real: "real",
  poupanca: "poupanca",
  cdi: "cdi",
} as const;

const MICRO_POR_PONTO = 1_000_000;
/** Casas mínimas mostradas numa taxa (13,65%); a poupança usa as 4 publicadas (0,6654%). */
const CASAS_MINIMAS = 2;

/** Milionésimos de ponto percentual → "13,65%" / "0,6654%", sem float e sem zeros à direita além de 2 casas. */
export function formatMicroPct(microPct: number): string {
  const inteira = Math.trunc(microPct / MICRO_POR_PONTO);
  const fracao = String(microPct % MICRO_POR_PONTO).padStart(6, "0");
  const casas = Math.max(CASAS_MINIMAS, fracao.replace(/0+$/, "").length);
  return `${inteira.toLocaleString("pt-BR")},${fracao.slice(0, casas)}%`;
}

export type EstadoTaxas = { carregando: boolean; taxas: TaxasReferencia | undefined };

interface ModeloTaxa {
  id: string;
  chave: string;
  rotulo: string;
  cor: 4 | 5;
  unidade: "a.a." | "a.m.";
}

const POUPANCA: ModeloTaxa = { id: ID_SERIE.poupanca, chave: "poupancaCentavos", rotulo: "Na poupança", cor: 4, unidade: "a.m." };
const CDI: ModeloTaxa = { id: ID_SERIE.cdi, chave: "cdiCentavos", rotulo: "No CDI (bruto)", cor: 5, unidade: "a.a." };

/** Motivo de a série não estar disponível agora, ou `undefined` se está. */
function motivoIndisponivel(estado: EstadoTaxas, taxa: TaxaReferencia | null | undefined, calculada: boolean) {
  if (estado.carregando && !taxa) return "buscando taxa";
  if (!taxa) return "sem taxa hoje";
  return calculada ? undefined : "calculando";
}

function serieDeTaxa(modelo: ModeloTaxa, estado: EstadoTaxas, taxa: TaxaReferencia | null | undefined, calculada: boolean): SerieGrafico {
  return {
    id: modelo.id,
    chave: modelo.chave,
    rotulo: modelo.rotulo,
    cor: modelo.cor,
    inicialmenteOculta: true,
    indisponivel: motivoIndisponivel(estado, taxa, calculada),
    detalhe: taxa ? `${formatMicroPct(taxa.valorMicroPct)} ${modelo.unidade} · BC ${formatVencimento(taxa.dataReferencia)}` : undefined,
    aviso: taxa?.desatualizada ? "desatualizada" : undefined,
  };
}

export function montarSeriesJuros(estado: EstadoTaxas, r: JurosCompostosResultado | undefined): SerieGrafico[] {
  const taxas = estado.taxas;
  return [
    { id: ID_SERIE.saldo, chave: "saldoCentavos", rotulo: "Saldo", cor: 1, area: true },
    { id: ID_SERIE.aportado, chave: "aportadoCentavos", rotulo: "Você aportou", cor: 2, tracejada: true },
    { id: ID_SERIE.real, chave: "saldoRealCentavos", rotulo: "Em dinheiro de hoje", cor: 3, pontilhada: true, inicialmenteOculta: true },
    serieDeTaxa(POUPANCA, estado, taxas?.poupanca, r?.saldoFinalPoupancaCentavos != null),
    serieDeTaxa(CDI, estado, taxas?.cdi, r?.saldoFinalCdiCentavos != null),
  ];
}

/** "R$ 3.210,00 a mais que a poupança" — a diferença do saldo final contra cada comparação ligada. */
export function frasesComparacao(r: JurosCompostosResultado, visiveis: ReadonlySet<string>): string[] {
  const alvos = [
    { id: ID_SERIE.poupanca, final: r.saldoFinalPoupancaCentavos, nome: "a poupança" },
    { id: ID_SERIE.cdi, final: r.saldoFinalCdiCentavos, nome: "o CDI bruto" },
  ];
  return alvos.flatMap(({ id, final, nome }) => {
    if (!visiveis.has(id) || final == null) return [];
    const diferenca = r.saldoFinalCentavos - final;
    if (diferenca === 0) return [`O mesmo que ${nome}`];
    return [`${formatCentavos(Math.abs(diferenca))} a ${diferenca > 0 ? "mais" : "menos"} que ${nome}`];
  });
}
