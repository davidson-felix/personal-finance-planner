import { memo, useId, useMemo, useRef, useState } from "react";
import { observeElementRect, useVirtualizer } from "@tanstack/react-virtual";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatCentavos, formatCentavosCompacto } from "@/lib/format";
import { type CorSerie, corDaSerie, tracoDaSerie } from "./estiloSerie";
import { LegendaSeries } from "./LegendaSeries";
import { type SerieAlternavel, type Visibilidade, idDaSerie, useSeriesVisiveis } from "./useSeriesVisiveis";
import { usePrivacidade } from "@/hooks/usePrivacidade";

export interface SerieGrafico extends SerieAlternavel {
  rotulo: string;
  cor: CorSerie;
  /** Opção mais vantajosa: traço mais grosso e selo na legenda. */
  vencedora?: boolean;
  /** Preenchimento suave sob a linha — só na série principal. */
  area?: boolean;
  /** Tracejada: série de referência (ex.: total aportado). */
  tracejada?: boolean;
  /** Pontilhada: série derivada de outra (ex.: saldo em dinheiro de hoje). */
  pontilhada?: boolean;
  /** Texto curto ao lado do rótulo na legenda (ex.: a taxa usada, "13,65% a.a."). */
  detalhe?: string;
  /** Aviso discreto na legenda (ex.: "desatualizada"). */
  aviso?: string;
}

export interface ReferenciaGrafico {
  eixo: "x" | "y";
  valor: number;
  rotulo: string;
}

type Ponto = Record<string, number | string | null>;
type Formatador = (v: number) => string;

// Recharts 3: identidade estável pra não sujar a store a cada render.
const MARGEM = { top: 8, right: 12, bottom: 0, left: 4 };
const TICK = { fill: "var(--color-fg-subtle)", fontSize: 11 };
const EIXO = { axisLine: false, tickLine: false, tick: TICK };
const CURSOR = { stroke: "var(--color-border-hover)" };
const ROTULO_REFERENCIA = { fill: "var(--color-fg-muted)", fontSize: 11, position: "insideTopLeft" as const };
const ROTULO_REFERENCIA_DIREITA = { fill: "var(--color-fg-muted)", fontSize: 11, position: "insideTopRight" as const };
const DOMINIO_X: [string, string] = ["dataMin", "dataMax"];
const DOMINIO_Y_DINHEIRO: [number, string] = [0, "auto"];
const DOMINIO_Y_MENOR_VALOR: [string, string] = ["dataMin", "dataMax"];

/** Valor numérico de uma série no ponto; `null` quando a série não tem dado ali. */
function valorDe(ponto: Ponto, chave: string): number | null {
  const v = ponto[chave];
  return typeof v === "number" ? v : null;
}

const exibir = (v: number | null, formatar: Formatador) => (v === null ? "—" : formatar(v));

interface ItemTooltip {
  payload?: Ponto;
}

interface PropsCaixaTooltip {
  active?: boolean;
  payload?: ItemTooltip[];
  series: readonly SerieGrafico[];
  chaveX: string;
  formatarX: Formatador;
  formatarValor: Formatador;
}

function CaixaTooltip({ active, payload, series, chaveX, formatarX, formatarValor }: PropsCaixaTooltip) {
  const ponto = payload?.[0]?.payload;
  if (!active || !ponto) return null;
  return (
    <div className="rounded-md border border-border bg-bg-elevated px-3 py-2">
      <p className="text-xs text-fg-muted">{formatarX(Number(ponto[chaveX]))}</p>
      {series.map((s) => (
        <p key={idDaSerie(s)} className="flex items-center gap-2 text-xs text-fg-muted">
          <span className="inline-block size-2 rounded-full" style={{ background: corDaSerie(s.cor) }} aria-hidden="true" />
          {s.rotulo}
          <span className="ml-auto pl-3 font-mono text-sm tabular-nums text-fg">
            {exibir(valorDe(ponto, s.chave), formatarValor)}
          </span>
        </p>
      ))}
    </div>
  );
}

interface PropsTabela {
  /** Nome da região rolável para o leitor de tela ("Tabela: <título do gráfico>"). */
  rotulo: string;
  dados: readonly object[];
  series: readonly SerieGrafico[];
  chaveX: string;
  formatarX: Formatador;
  formatarValor: Formatador;
}

/**
 * Caixa rolável da tabela: entra no Tab (`tabIndex=0`) para as setas e o
 * Page Up/Down rolarem sem mouse, com anel de foco e nome de região.
 */
function caixaRolavel(rotulo: string) {
  return {
    tabIndex: 0,
    role: "region",
    "aria-label": rotulo,
    className:
      "max-h-64 overflow-y-auto overflow-x-clip rounded-md border border-border outline-none focus-visible:ring-2 focus-visible:ring-cta/60",
  } as const;
}

/** Acima disto a tabela monta só as linhas visíveis (100 anos = 1.201 linhas × até 6 células). */
const LIMIAR_VIRTUALIZAR = 120;
/** `py-1` + `text-xs` + `border-t`: altura estimada de uma linha. */
const ALTURA_LINHA_PX = 25;
/** `max-h-64` da caixa. */
const ALTURA_CAIXA_PX = 256;

function Cabecalho({ series }: { series: readonly SerieGrafico[] }) {
  return (
    <thead className="sticky top-0 bg-bg-elevated text-fg-muted">
      <tr aria-rowindex={1}>
        <th scope="col" className="px-3 py-1.5 text-left font-medium">Quando</th>
        {series.map((s) => (
          <th key={idDaSerie(s)} scope="col" className="px-3 py-1.5 text-right font-medium">
            {s.rotulo}
          </th>
        ))}
      </tr>
    </thead>
  );
}

function Linha({ ponto, indice, series, chaveX, formatarX, formatarValor }: Omit<PropsTabela, "dados" | "rotulo"> & { ponto: Ponto; indice: number }) {
  return (
    <tr aria-rowindex={indice + 2} className="border-t border-border">
      <td className="px-3 py-1 text-fg-muted">{formatarX(Number(ponto[chaveX]))}</td>
      {series.map((s) => (
        <td key={idDaSerie(s)} className="px-3 py-1 text-right font-mono tabular-nums text-fg">
          {exibir(valorDe(ponto, s.chave), formatarValor)}
        </td>
      ))}
    </tr>
  );
}

function TabelaCompleta({ rotulo, dados, ...resto }: PropsTabela) {
  const pontos = dados as readonly Ponto[];
  return (
    <div {...caixaRolavel(rotulo)}>
      <table className="w-full text-xs" aria-rowcount={pontos.length + 1}>
        <Cabecalho series={resto.series} />
        <tbody>
          {pontos.map((ponto, indice) => (
            <Linha key={String(ponto[resto.chaveX])} ponto={ponto} indice={indice} {...resto} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Prazo longo: só a janela visível (+10 de folga) vira `<tr>`; linhas espaçadoras mantêm a
 * rolagem e o cabeçalho `sticky`. `aria-rowcount`/`aria-rowindex` dizem ao leitor de tela o total.
 */
function TabelaVirtual({ rotulo, dados, ...resto }: PropsTabela) {
  const pontos = dados as readonly Ponto[];
  const caixa = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({
    count: pontos.length,
    getScrollElement: () => caixa.current,
    estimateSize: () => ALTURA_LINHA_PX,
    overscan: 10,
    // Antes da 1ª medida (e no jsdom) começa mostrando a primeira janela.
    initialRect: { width: 0, height: ALTURA_CAIXA_PX },
    observeElementRect: (instance, cb) => {
      return observeElementRect(instance, (rect) => {
        cb({
          width: rect.width,
          height: rect.height || ALTURA_CAIXA_PX,
        });
      });
    },
    useFlushSync: false,
  });
  const itens = virtual.getVirtualItems();
  const antes = itens[0]?.start ?? 0;
  const depois = virtual.getTotalSize() - (itens[itens.length - 1]?.end ?? 0);
  const colunas = resto.series.length + 1;
  return (
    <div ref={caixa} {...caixaRolavel(rotulo)}>
      <table className="w-full text-xs" aria-rowcount={pontos.length + 1}>
        <Cabecalho series={resto.series} />
        <tbody>
          {antes > 0 && (
            <tr aria-hidden="true" style={{ height: antes }}>
              <td colSpan={colunas} />
            </tr>
          )}
          {itens.map((item) => (
            <Linha key={item.key} ponto={pontos[item.index]} indice={item.index} {...resto} />
          ))}
          {depois > 0 && (
            <tr aria-hidden="true" style={{ height: depois }}>
              <td colSpan={colunas} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function Tabela(props: PropsTabela) {
  return props.dados.length > LIMIAR_VIRTUALIZAR ? <TabelaVirtual {...props} /> : <TabelaCompleta {...props} />;
}

/** Uma série desenhada: área (principal) ou linha. */
function marcaDaSerie(s: SerieGrafico, idGradiente: string) {
  const comum = {
    type: "monotone" as const,
    dataKey: s.chave,
    name: s.rotulo,
    stroke: corDaSerie(s.cor),
    strokeWidth: s.vencedora ? 3 : 2,
    dot: false,
    activeDot: { r: 4, fill: corDaSerie(s.cor), stroke: "var(--color-bg)", strokeWidth: 2 },
    isAnimationActive: false,
  };
  if (s.area) return <Area key={idDaSerie(s)} {...comum} fill={`url(#${idGradiente})`} />;
  return <Line key={idDaSerie(s)} {...comum} strokeDasharray={tracoDaSerie(s)} strokeLinecap="round" />;
}

interface PropsGrafico {
  titulo: string;
  /** Pontos da série — qualquer objeto com `chaveX` e as chaves das séries, numéricas (ou `null` sem dado). */
  dados: readonly object[];
  chaveX: string;
  /** Rótulo curto do eixo X (ex.: "5a"). */
  formatarEixoX: Formatador;
  /** Marcas do eixo X em fronteiras inteiras (`eixoTempo.ts`); sem isso, o Recharts escolhe. */
  ticksX?: readonly number[];
  /** Rótulo completo no tooltip e na tabela (ex.: "5 anos e 3 meses"). */
  formatarX: Formatador;
  series: SerieGrafico[];
  referencias?: ReferenciaGrafico[];
  /** Padrão: centavos → BRL. */
  formatarValor?: Formatador;
  formatarEixoY?: Formatador;
  /** O menor valor do eixo Y é o menor dado (câmbio), não zero (dinheiro). */
  eixoYDoMenorValor?: boolean;
  /** Onde lembrar quais séries o usuário ligou (uma chave por sub-aba). */
  idPersistencia?: string;
  /** Visibilidade controlada por fora (`useSeriesVisiveis` na tela), quando a tela também reage à escolha. */
  visibilidade?: Visibilidade;
}

interface PropsPlot extends PropsGrafico {
  visiveis: readonly SerieGrafico[];
  formatarValor: Formatador;
  formatarEixoY: Formatador;
}

/** Preenchimento suave sob a série principal (elemento, não componente: o Recharts o põe no SVG). */
function gradiente(id: string, cor: CorSerie) {
  return (
    <defs>
      <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor={corDaSerie(cor)} stopOpacity={0.22} />
        <stop offset="100%" stopColor={corDaSerie(cor)} stopOpacity={0} />
      </linearGradient>
    </defs>
  );
}

function linhaDeReferencia(r: ReferenciaGrafico, maxX: number) {
  const naBordaDireita = r.eixo === "x" && maxX > 0 && r.valor >= maxX * 0.8;
  return (
    <ReferenceLine
      key={`${r.eixo}-${r.valor}`}
      {...(r.eixo === "x" ? { x: r.valor } : { y: r.valor })}
      stroke="var(--color-fg-subtle)"
      strokeDasharray="3 3"
      ifOverflow="extendDomain"
      label={{ value: r.rotulo, ...(naBordaDireita ? ROTULO_REFERENCIA_DIREITA : ROTULO_REFERENCIA) }}
    />
  );
}

function Plot(props: PropsPlot) {
  const { dados, chaveX, formatarEixoX, ticksX, formatarX, visiveis, referencias = [], formatarValor } = props;
  // `useId` traz ":"/"«»", que quebram o `url(#…)` do preenchimento.
  const idGradiente = `grafico-${useId().replace(/[^\w-]/g, "")}`;
  const ultimoPonto = dados[dados.length - 1] as Ponto | undefined;
  const maxX = ultimoPonto ? Number(ultimoPonto[chaveX]) || 0 : 0;
  return (
    <div className="h-56 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={dados as Ponto[]} margin={MARGEM}>
          {gradiente(idGradiente, visiveis.find((s) => s.area)?.cor ?? 1)}
          <CartesianGrid vertical={false} stroke="var(--color-border)" />
          <XAxis
            {...EIXO}
            dataKey={chaveX}
            type="number"
            domain={DOMINIO_X}
            ticks={ticksX as number[] | undefined}
            interval={ticksX ? 0 : "preserveEnd"}
            allowDecimals={false}
            tickFormatter={formatarEixoX}
            minTickGap={24}
          />
          {/* Escala só com as séries desenhadas: ocultar uma série grande reescala o eixo. */}
          <YAxis
            {...EIXO}
            tickFormatter={props.formatarEixoY}
            width={72}
            tickCount={4}
            domain={props.eixoYDoMenorValor ? DOMINIO_Y_MENOR_VALOR : DOMINIO_Y_DINHEIRO}
          />
          <Tooltip
            cursor={CURSOR}
            content={<CaixaTooltip series={visiveis} chaveX={chaveX} formatarX={formatarX} formatarValor={formatarValor} />}
          />
          {referencias.map((r) => linhaDeReferencia(r, maxX))}
          {visiveis.map((s) => marcaDaSerie(s, idGradiente))}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * Evolução de uma simulação (calculadoras e câmbio): uma escala só, linhas
 * finas, área só na série principal, grade recessiva, mira + tooltip. A cor
 * segue a entidade; a opção vencedora tem traço mais grosso e selo com
 * ícone — nunca cor sozinha.
 *
 * A legenda liga e desliga séries (`LegendaSeries`); o eixo Y, o tooltip e
 * "Ver tabela" mostram **só as visíveis** — a tabela é o gêmeo acessível do
 * gráfico e segue a mesma escolha, que a legenda (acima dos dois) controla.
 */
export const GraficoSimulacao = memo(function GraficoSimulacao(props: PropsGrafico) {
  usePrivacidade();
  const { titulo, dados, chaveX, formatarX, series, idPersistencia, visibilidade } = props;
  const formatarValor = props.formatarValor ?? formatCentavos;
  const formatarEixoY = props.formatarEixoY ?? formatCentavosCompacto;
  const [emTabela, setEmTabela] = useState(false);
  // Sem controle de fora, o próprio gráfico guarda a escolha (o hook roda sempre: regra dos hooks).
  const interna = useSeriesVisiveis(series, visibilidade ? undefined : idPersistencia);
  const { visiveis: idsVisiveis, alternar } = visibilidade ?? interna;
  const visiveis = useMemo(() => series.filter((s) => idsVisiveis.has(idDaSerie(s))), [series, idsVisiveis]);

  return (
    <figure className="flex flex-col gap-2" aria-label={titulo}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <figcaption className="text-xs font-medium text-fg-muted">{titulo}</figcaption>
        {/* O rótulo diz a ação (sem `aria-pressed`, que somado ao rótulo trocado lia "Ver gráfico, pressionado"). */}
        <button
          type="button"
          onClick={() => setEmTabela((atual) => !atual)}
          className="min-h-7 rounded px-1 text-xs text-fg-subtle underline-offset-2 outline-none hover:text-fg-muted hover:underline focus-visible:ring-2 focus-visible:ring-cta/60"
        >
          {emTabela ? "Ver gráfico" : "Ver tabela"}
        </button>
      </div>
      <LegendaSeries series={series} visiveis={idsVisiveis} alternar={alternar} />
      {emTabela ? (
        <Tabela rotulo={`Tabela: ${titulo}`} dados={dados} series={visiveis} chaveX={chaveX} formatarX={formatarX} formatarValor={formatarValor} />
      ) : (
        <Plot {...props} visiveis={visiveis} formatarValor={formatarValor} formatarEixoY={formatarEixoY} />
      )}
    </figure>
  );
});
