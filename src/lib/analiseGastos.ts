import { classificarDesvio, type NivelDesvio } from "@/lib/desvioMedia";
import { ORDEM_MESES } from "@/lib/format";
import type { PontoGastoMensal } from "@/lib/historico";
import type { LinhaOrcamento } from "@/lib/orcamento";
import type { PontoEvolucao } from "@/types/domain";

/** Três cores da Análise de gastos: as cinco faixas de `desvioMedia` reduzidas a abaixo / na média / acima. */
export type Semaforo = "verde" | "amarelo" | "vermelho";

export function semaforoDe(nivel: NivelDesvio): Semaforo {
  if (nivel === "na-media") return "amarelo";
  return nivel === "abaixo" || nivel === "muito-abaixo" ? "verde" : "vermelho";
}

/** "+12%", "−4%", "0%": o sinal vai escrito porque a cor sozinha não basta (daltonismo). */
export function formatPctComSinal(pct: number, casas = 0): string {
  const fator = 10 ** casas;
  const arredondado = Math.round(pct * fator) / fator;
  const texto = Math.abs(arredondado).toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas });
  if (arredondado === 0) return `${texto}%`;
  return `${arredondado > 0 ? "+" : "−"}${texto}%`;
}

function rotuloDoMes(periodo: string): string {
  const chave = ORDEM_MESES[Number(periodo.slice(5, 7)) - 1];
  return chave ? chave[0] + chave.slice(1).toLowerCase() : periodo;
}

function pctContra(valor: number, referencia: number | null): number | null {
  if (referencia == null || referencia <= 0) return null;
  return Math.round(((valor - referencia) * 100) / referencia);
}

export interface MesGasto {
  periodo: string;
  rotulo: string;
  totalCentavos: number;
  /** Desvio contra a média, em % inteiro com sinal; null sem média. */
  pct: number | null;
  semaforo: Semaforo | null;
  /** Mês corrente: ainda pode mudar, o gráfico o desenha como previsto. */
  atual: boolean;
}

export function mesesDeGasto(
  pontos: PontoGastoMensal[],
  media: number | null,
  periodoAtual: string | null,
  quantos = 7,
): MesGasto[] {
  return pontos.slice(-quantos).map((p) => {
    const desvio = classificarDesvio(p.totalCentavos, media);
    return {
      periodo: p.periodo,
      rotulo: rotuloDoMes(p.periodo),
      totalCentavos: p.totalCentavos,
      pct: pctContra(p.totalCentavos, media),
      semaforo: desvio ? semaforoDe(desvio.nivel) : null,
      atual: p.periodo === periodoAtual,
    };
  });
}

export interface CategoriaContraMeta {
  categoria: string;
  gastoCentavos: number;
  metaCentavos: number;
  pct: number;
  semaforo: Semaforo;
  /** Passou da meta além da faixa de oscilação normal (±5%). */
  acima: boolean;
}

/** Categorias com meta, da mais acima para a mais abaixo; sem meta não há contra o que medir. */
export function categoriasContraMeta(linhas: LinhaOrcamento[]): CategoriaContraMeta[] {
  const itens: CategoriaContraMeta[] = [];
  for (const l of linhas) {
    const desvio = classificarDesvio(l.realizadoCentavos, l.orcadoCentavos);
    const pct = pctContra(l.realizadoCentavos, l.orcadoCentavos);
    if (desvio == null || pct == null || l.orcadoCentavos == null) continue;
    const semaforo = semaforoDe(desvio.nivel);
    itens.push({
      categoria: l.categoria,
      gastoCentavos: l.realizadoCentavos,
      metaCentavos: l.orcadoCentavos,
      pct,
      semaforo,
      acima: semaforo === "vermelho",
    });
  }
  return itens.sort((a, b) => b.pct - a.pct);
}

export interface MesPatrimonio {
  periodo: string;
  rotulo: string;
  valorCentavos: number;
  /** Variação contra o mês anterior, em % com casas; null no primeiro mês. */
  variacaoPct: number | null;
}

/** A evolução vem por dia; a análise fica com o último ponto de cada mês. */
export function patrimonioPorMes(pontos: PontoEvolucao[], quantos = 6): MesPatrimonio[] {
  const ultimoDoMes = new Map<string, PontoEvolucao>();
  for (const p of [...pontos].sort((a, b) => a.data.localeCompare(b.data))) {
    ultimoDoMes.set(p.data.slice(0, 7), p);
  }
  const meses = [...ultimoDoMes.entries()].slice(-quantos);
  return meses.map(([periodo, p], i) => {
    const anterior = i > 0 ? meses[i - 1][1].valorCentavosBrl : null;
    return {
      periodo,
      rotulo: rotuloDoMes(periodo),
      valorCentavos: p.valorCentavosBrl,
      variacaoPct: anterior != null && anterior > 0 ? ((p.valorCentavosBrl - anterior) * 100) / anterior : null,
    };
  });
}

/** Variação do primeiro ao último mês da série; null com menos de dois meses. */
export function variacaoNoPeriodo(meses: MesPatrimonio[]): number | null {
  if (meses.length < 2 || meses[0].valorCentavos <= 0) return null;
  const ultimo = meses[meses.length - 1].valorCentavos;
  return ((ultimo - meses[0].valorCentavos) * 100) / meses[0].valorCentavos;
}
