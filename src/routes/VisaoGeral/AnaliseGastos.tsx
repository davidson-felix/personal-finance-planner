import { memo, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Eye, EyeOff } from "lucide-react";
import { BotaoAtualizarCotacoes, BotaoMaterializarHistorico } from "@/components/acoes-rapidas/AcoesRapidas";
import { CurrencyCell } from "@/components/currency-cell/CurrencyCell";
import { Button } from "@/components/ui/button";
import { usePortfolioEvolucao } from "@/hooks/usePortfolio";
import { useHistoricoGastosMensais } from "@/hooks/useHistorico";
import {
  categoriasContraMeta,
  formatPctComSinal,
  mesesDeGasto,
  patrimonioPorMes,
  variacaoNoPeriodo,
  type CategoriaContraMeta,
  type MesGasto,
  type MesPatrimonio,
} from "@/lib/analiseGastos";
import { formatCentavos, ORDEM_MESES } from "@/lib/format";
import { mesclarGastoMensal, pontosDeGastoMensal } from "@/lib/historico";
import { comparativoOrcamento } from "@/lib/orcamento";
import { cn } from "@/lib/utils";
import type { ContaSaida, GastoMensal, PontoEvolucao, TotalMes } from "@/types/domain";

type Quadro = "gastos" | "categorias" | "patrimonio";

const ABAS: Quadro[] = ["gastos", "categorias", "patrimonio"];
const SEM_GASTOS: GastoMensal[] = [];
const SEM_EVOLUCAO: PontoEvolucao[] = [];
const SEM_CATEGORIAS: CategoriaContraMeta[] = [];

const TITULO_TABELA: Record<Quadro, string> = {
  gastos: "Detalhamento por mês",
  categorias: "Metas por categoria",
  patrimonio: "Evolução patrimonial",
};

function IndicadorPonto({ destaque, positivo }: { destaque: boolean; positivo?: boolean }) {
  if (!destaque && positivo == null) return null;
  const cor = destaque ? "bg-coral-sobria" : positivo ? "bg-pos-sobria" : "bg-fg-subtle";
  return <span aria-hidden="true" className={cn("mr-1.5 inline-block size-2 rounded-full", cor)} />;
}

/** Gráfico de barras sóbrio: barras monocromáticas, média tracejada e coral só no pico acima da média. */
function MiniBarrasSobria({ meses, mediaGasto }: { meses: MesGasto[]; mediaGasto: number | null }) {
  const largura = 520;
  const altura = 116;
  const padX = 18;
  const larguraBarra = 22;
  const alturaTopo = 78;
  const baseY = 92;
  const maximo = Math.max(...meses.map((m) => m.totalCentavos), mediaGasto ?? 0, 1);
  const passo = Math.floor((largura - padX * 2) / Math.max(meses.length, 1));
  const maxValor = Math.max(...meses.map((m) => m.totalCentavos), 0);

  const avgY =
    mediaGasto != null && mediaGasto > 0
      ? Math.max(14, Math.min(baseY - 4, baseY - Math.round((mediaGasto / maximo) * alturaTopo)))
      : null;

  return (
    <svg
      role="img"
      aria-label="Gasto mensal sóbrio"
      viewBox={`0 0 ${largura} ${altura}`}
      className="h-auto w-full"
    >
      {avgY != null && (
        <>
          <line
            x1={6}
            y1={avgY}
            x2={largura - 6}
            y2={avgY}
            stroke="rgba(255, 255, 255, 0.22)"
            strokeDasharray="3 3"
            strokeWidth={1}
          />
          <text
            x={largura - 8}
            y={avgY - 4}
            textAnchor="end"
            fill="#8e97a6"
            fontSize={10}
            fontFamily="IBM Plex Sans Variable, sans-serif"
          >
            média
          </text>
        </>
      )}
      {meses.map((m, i) => {
        const bh = m.totalCentavos > 0 ? Math.max(8, Math.round((m.totalCentavos / maximo) * alturaTopo)) : 2;
        const x = padX + i * passo + Math.round((passo - larguraBarra) / 2);
        const y = baseY - bh;
        const ehPicoAcimaMedia =
          m.totalCentavos === maxValor &&
          m.totalCentavos > 0 &&
          mediaGasto != null &&
          m.totalCentavos > mediaGasto;
        const fill = ehPicoAcimaMedia
          ? "var(--color-coral-sobria)"
          : m.atual
            ? "rgba(255, 255, 255, 0.46)"
            : "rgba(255, 255, 255, 0.20)";
        return (
          <g key={m.periodo}>
            <rect x={x} y={y} width={larguraBarra} height={bh} rx={2} fill={fill}>
              <title>
                {m.rotulo}: {formatCentavos(m.totalCentavos)}
                {m.pct != null ? ` (${formatPctComSinal(m.pct)} da média)` : ""}
              </title>
            </rect>
            <text
              x={x + larguraBarra / 2}
              y={altura - 6}
              textAnchor="middle"
              fill="#8e97a6"
              fontSize={10}
              fontFamily="IBM Plex Sans Variable, sans-serif"
            >
              {m.rotulo}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/** Réguas sóbrias por categoria: barra monocromática, coral só acima de 100%, traço da meta em 76.9%. */
function ReguasSobrias({ itens }: { itens: CategoriaContraMeta[] }) {
  return (
    <div className="flex flex-col gap-3">
      {itens.slice(0, 5).map((c) => {
        const ratio = c.metaCentavos > 0 ? c.gastoCentavos / c.metaCentavos : 0;
        const fillPct = Math.min(100, Math.round((ratio / 1.3) * 100));
        const estourou = ratio > 1;
        return (
          <div key={c.categoria} className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between gap-3 text-rotulo">
              <span className="truncate text-fg">{c.categoria}</span>
              <span className={cn("tabular-nums", estourou ? "text-coral-sobria" : "text-fg-muted")}>
                <CurrencyCell centavos={c.gastoCentavos} /> / <CurrencyCell centavos={c.metaCentavos} />
              </span>
            </div>
            <div className="relative h-0.5 rounded-xs bg-hairline">
              <div
                className="h-full rounded-xs"
                style={{
                  width: `${fillPct}%`,
                  backgroundColor: estourou ? "var(--color-coral-sobria)" : "rgba(255, 255, 255, 0.42)",
                }}
              />
              <div
                aria-hidden="true"
                className="absolute -top-0.5 -bottom-0.5 w-px bg-fg-muted"
                style={{ left: "76.9%" }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Gráfico patrimonial sóbrio: linha #6bb89c (--color-pos-sobria) com área suave. */
function MiniLinhaSobria({ meses }: { meses: MesPatrimonio[] }) {
  const largura = 520;
  const altura = 116;
  const valores = meses.map((m) => m.valorCentavos);
  const minimo = Math.min(...valores);
  const maximo = Math.max(...valores);
  const faixa = maximo - minimo || 1;
  const pts = meses.map((m, i) => ({
    x: Math.round(12 + (i / Math.max(meses.length - 1, 1)) * (largura - 24)),
    y: Math.round(86 - ((m.valorCentavos - minimo) / faixa) * 66),
  }));
  const d = pts.map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x} ${pt.y}`).join(" ");
  const area = `${d} L${pts[pts.length - 1].x} 90 L${pts[0].x} 90 Z`;
  const ultimo = pts[pts.length - 1];
  const primeiroMes = meses[0]?.rotulo ?? "";
  const ultimoMes = meses[meses.length - 1]?.rotulo ?? "";

  return (
    <svg
      role="img"
      aria-label="Evolução patrimonial"
      viewBox={`0 0 ${largura} ${altura}`}
      className="h-auto w-full"
    >
      <path d={area} fill="rgba(107, 184, 156, 0.08)" />
      <path
        d={d}
        fill="none"
        stroke="var(--color-pos-sobria)"
        strokeWidth={1.8}
        vectorEffect="non-scaling-stroke"
      />
      <circle cx={ultimo.x} cy={ultimo.y} r={3.2} fill="var(--color-pos-sobria)" />
      <text
        x={12}
        y={110}
        fill="#8e97a6"
        fontSize={10}
        fontFamily="IBM Plex Sans Variable, sans-serif"
      >
        {primeiroMes}
      </text>
      <text
        x={508}
        y={110}
        textAnchor="end"
        fill="#8e97a6"
        fontSize={10}
        fontFamily="IBM Plex Sans Variable, sans-serif"
      >
        {ultimoMes}
      </text>
    </svg>
  );
}

function EstadoQuadro({
  texto,
  acao,
  erro = false,
  carregando = false,
}: {
  texto: string;
  acao?: ReactNode;
  erro?: boolean;
  carregando?: boolean;
}) {
  if (erro) {
    return (
      <div className="flex flex-col items-start gap-2 py-2">
        <p role="alert" className="text-rotulo text-negative">
          {texto}
        </p>
        {acao}
      </div>
    );
  }
  if (carregando) {
    return (
      <p role="status" aria-busy="true" className="py-2 text-rotulo text-fg-muted">
        {texto}
      </p>
    );
  }
  return (
    <div className="flex flex-col items-start gap-2 py-2">
      <p className="text-rotulo text-fg-muted">{texto}</p>
      {acao}
    </div>
  );
}

function TabelaGastos({ meses }: { meses: MesGasto[] }) {
  return (
    <>
      <thead>
        <tr>
          <Th>Mês</Th>
          <Th direita>Gasto</Th>
          <Th direita>Contra a média</Th>
        </tr>
      </thead>
      <tbody>
        {[...meses].reverse().map((m) => (
          <tr key={m.periodo} className={cn(m.atual && "font-semibold text-fg")}>
            <Td>
              {m.rotulo} {m.atual && <span className="text-xs font-normal text-fg-muted">previsto</span>}
            </Td>
            <Td direita>
              <CurrencyCell centavos={m.totalCentavos} />
            </Td>
            <Td direita className="font-mono tabular-nums">
              <IndicadorPonto destaque={m.semaforo === "vermelho"} positivo={m.semaforo === "verde"} />
              {m.pct == null ? "—" : formatPctComSinal(m.pct)}
            </Td>
          </tr>
        ))}
      </tbody>
    </>
  );
}

function TabelaCategorias({ itens }: { itens: CategoriaContraMeta[] }) {
  return (
    <>
      <thead>
        <tr>
          <Th>Categoria</Th>
          <Th direita>Gasto</Th>
          <Th direita>Meta</Th>
          <Th direita>Contra a meta</Th>
        </tr>
      </thead>
      <tbody>
        {itens.map((c) => (
          <tr key={c.categoria}>
            <Td>{c.categoria}</Td>
            <Td direita>
              <CurrencyCell centavos={c.gastoCentavos} />
            </Td>
            <Td direita>
              <CurrencyCell centavos={c.metaCentavos} className="text-fg-muted" />
            </Td>
            <Td direita className={cn("font-mono tabular-nums", c.acima ? "text-coral-sobria" : "text-pos-sobria")}>
              <IndicadorPonto destaque={c.acima} positivo={!c.acima} />
              {formatPctComSinal(c.pct)}
            </Td>
          </tr>
        ))}
      </tbody>
    </>
  );
}

function TabelaPatrimonio({ meses, visivel }: { meses: MesPatrimonio[]; visivel: boolean }) {
  return (
    <>
      <thead>
        <tr>
          <Th>Mês</Th>
          <Th direita>Variação no mês</Th>
          <Th direita>Patrimônio</Th>
        </tr>
      </thead>
      <tbody>
        {meses
          .slice(1)
          .reverse()
          .map((m, idx) => (
            <tr key={m.periodo} className={cn(idx === 0 && "font-semibold text-fg")}>
              <Td>{m.rotulo}</Td>
              <Td direita className="font-mono tabular-nums text-pos-sobria">
                {m.variacaoPct == null ? "—" : formatPctComSinal(m.variacaoPct, 1)}
              </Td>
              <Td direita className="text-fg-muted">
                {visivel ? <CurrencyCell centavos={m.valorCentavos} /> : "escondido"}
              </Td>
            </tr>
          ))}
      </tbody>
    </>
  );
}

function Th({ children, direita, className }: { children: ReactNode; direita?: boolean; className?: string }) {
  return (
    <th
      scope="col"
      className={`text-rotulo ${cn(
        "border-b border-hairline-strong px-2.5 py-2 font-medium text-fg-muted",
        direita ? "text-right" : "text-left",
        className,
      )}`}
    >
      {children}
    </th>
  );
}

function Td({ children, direita, className }: { children: ReactNode; direita?: boolean; className?: string }) {
  return (
    <td className={cn("border-b border-hairline px-2.5 py-2", direita && "text-right", className)}>
      {children}
    </td>
  );
}

export interface AnaliseGastosProps {
  contas: ContaSaida[];
  metas: Record<string, number>;
  totaisAno?: Record<string, TotalMes>;
  ano?: string;
  /** Chave do mês corrente ("OUT"), para marcar o mês ainda aberto como previsto. */
  mes?: string;
  mediaGasto: number | null;
  /** Relógio compartilhado da aba; evita timer duplicado de meia-noite. */
  hoje?: Date;
  /** Categorias já comparadas contra a meta (evita recomputar dentro do Dock). */
  categorias?: CategoriaContraMeta[];
  /** Callback opcional ao apertar Esc sem tabela aberta (usado pelo Dock 5). */
  aoFecharAnalise?: () => void;
}

/**
 * Análise Sóbria A2 (redesign OLED): três abas sublinhadas (Gasto, Metas, Patrimônio)
 * com gráficos monocromáticos sóbrios e painel de detalhamento em tabela sob demanda.
 */
export const AnaliseGastos = memo(function AnaliseGastos({
  contas,
  metas,
  totaisAno,
  ano,
  mes,
  mediaGasto,
  hoje,
  categorias: categoriasProp,
  aoFecharAnalise,
}: AnaliseGastosProps) {
  const hojeEfetivo = useMemo(() => hoje ?? new Date(), [hoje]);
  const historicoQuery = useHistoricoGastosMensais();
  const evolucaoQuery = usePortfolioEvolucao();
  const [abaAtiva, setAbaAtiva] = useState<Quadro>("gastos");
  const [tabelaAberta, setTabelaAberta] = useState(false);
  const [valoresVisiveis, setValoresVisiveis] = useState(false);
  const botaoDetalharRef = useRef<HTMLButtonElement>(null);
  const abasRefs = useRef<Partial<Record<Quadro, HTMLButtonElement | null>>>({});
  const [refazendoHist, setRefazendoHist] = useState(false);
  const refazendoHistRef = useRef(false);
  const [refazendoEvol, setRefazendoEvol] = useState(false);
  const refazendoEvolRef = useRef(false);

  function tentarHistorico() {
    if (historicoQuery.isFetching || refazendoHistRef.current) return;
    refazendoHistRef.current = true;
    setRefazendoHist(true);
    void historicoQuery.refetch().finally(() => {
      refazendoHistRef.current = false;
      setRefazendoHist(false);
    });
  }

  function tentarEvolucao() {
    if (evolucaoQuery.isFetching || refazendoEvolRef.current) return;
    refazendoEvolRef.current = true;
    setRefazendoEvol(true);
    void evolucaoQuery.refetch().finally(() => {
      refazendoEvolRef.current = false;
      setRefazendoEvol(false);
    });
  }

  const periodoAtual = useMemo(() => {
    const indice = mes ? ORDEM_MESES.indexOf(mes.toUpperCase() as (typeof ORDEM_MESES)[number]) : -1;
    return ano && indice >= 0 ? `${ano}-${String(indice + 1).padStart(2, "0")}` : null;
  }, [ano, mes]);

  const meses = useMemo(
    () =>
      mesesDeGasto(
        pontosDeGastoMensal(mesclarGastoMensal(historicoQuery.data ?? SEM_GASTOS, totaisAno, ano)),
        mediaGasto,
        periodoAtual,
        8,
      ),
    [historicoQuery.data, totaisAno, ano, mediaGasto, periodoAtual],
  );
  const categoriasCalculadas = useMemo(
    () =>
      categoriasProp != null
        ? undefined
        : categoriasContraMeta(comparativoOrcamento(contas, metas, hojeEfetivo)),
    [categoriasProp, contas, metas, hojeEfetivo],
  );
  const categorias = categoriasProp ?? categoriasCalculadas ?? SEM_CATEGORIAS;
  const patrimonio = useMemo(() => patrimonioPorMes(evolucaoQuery.data ?? SEM_EVOLUCAO, 8), [evolucaoQuery.data]);
  const variacao = variacaoNoPeriodo(patrimonio);

  const ultimo = meses[meses.length - 1];
  const acimaDaMeta = categorias.filter((c) => c.acima).length;

  function selecionarAba(aba: Quadro) {
    setAbaAtiva(aba);
    setTabelaAberta(false);
  }

  function fecharTabela() {
    setTabelaAberta(false);
    botaoDetalharRef.current?.focus();
  }

  function aoTeclarSecao(evento: KeyboardEvent<HTMLElement>) {
    if (evento.key !== "Escape") return;
    if (tabelaAberta) {
      evento.preventDefault();
      evento.stopPropagation();
      fecharTabela();
    } else if (aoFecharAnalise) {
      evento.preventDefault();
      aoFecharAnalise();
    }
  }

  function aoTeclarTablist(evento: KeyboardEvent<HTMLDivElement>) {
    const idx = ABAS.indexOf(abaAtiva);
    if (evento.key === "ArrowRight") {
      evento.preventDefault();
      const prox = ABAS[(idx + 1) % ABAS.length];
      selecionarAba(prox);
      abasRefs.current[prox]?.focus();
    } else if (evento.key === "ArrowLeft") {
      evento.preventDefault();
      const ant = ABAS[(idx + ABAS.length - 1) % ABAS.length];
      selecionarAba(ant);
      abasRefs.current[ant]?.focus();
    }
  }

  const podeDetalhar =
    (abaAtiva === "gastos" && ultimo != null && !(historicoQuery.isError || refazendoHist)) ||
    (abaAtiva === "categorias" && categorias.length > 0) ||
    (abaAtiva === "patrimonio" && variacao != null && !(evolucaoQuery.isError || refazendoEvol));

  return (
    <section
      data-nao-essencial
      aria-label="Análise de gastos"
      onKeyDown={aoTeclarSecao}
      className="flex flex-col"
    >
      <div className="mx-auto w-full max-w-container-analise px-6 pt-5 pb-6">
        <div
          role="tablist"
          aria-label="Análise financeira"
          onKeyDown={aoTeclarTablist}
          className="mb-4 flex gap-4 border-b border-hairline"
        >
          <button
            ref={(el) => {
              abasRefs.current.gastos = el;
            }}
            type="button"
            role="tab"
            id="a2-tab-gastos"
            aria-selected={abaAtiva === "gastos"}
            aria-controls="a2-panel-gastos"
            tabIndex={abaAtiva === "gastos" ? 0 : -1}
            onClick={() => selecionarAba("gastos")}
            className={`text-rotulo ${cn(
              "border-b-2 px-0.5 pt-2 pb-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta",
              abaAtiva === "gastos"
                ? "border-fg font-semibold text-fg"
                : "border-transparent font-medium text-fg-muted hover:text-fg",
            )}`}
          >
            Gasto{ultimo ? <> · <CurrencyCell centavos={ultimo.totalCentavos} /></> : null}
          </button>

          <button
            ref={(el) => {
              abasRefs.current.categorias = el;
            }}
            type="button"
            role="tab"
            id="a2-tab-categorias"
            aria-selected={abaAtiva === "categorias"}
            aria-controls="a2-panel-categorias"
            tabIndex={abaAtiva === "categorias" ? 0 : -1}
            onClick={() => selecionarAba("categorias")}
            className={`text-rotulo ${cn(
              "border-b-2 px-0.5 pt-2 pb-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta",
              abaAtiva === "categorias"
                ? "border-fg font-semibold text-fg"
                : "border-transparent font-medium text-fg-muted hover:text-fg",
            )}`}
          >
            Metas
            {categorias.length > 0 && (
              <>
                {" · "}
                <span className={acimaDaMeta > 0 ? "text-coral-sobria" : "text-pos-sobria"}>
                  {acimaDaMeta > 0 ? `${acimaDaMeta} acima` : "em dia"}
                </span>
              </>
            )}
          </button>

          <button
            ref={(el) => {
              abasRefs.current.patrimonio = el;
            }}
            type="button"
            role="tab"
            id="a2-tab-patrimonio"
            aria-selected={abaAtiva === "patrimonio"}
            aria-controls="a2-panel-patrimonio"
            tabIndex={abaAtiva === "patrimonio" ? 0 : -1}
            onClick={() => selecionarAba("patrimonio")}
            className={`text-rotulo ${cn(
              "border-b-2 px-0.5 pt-2 pb-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta",
              abaAtiva === "patrimonio"
                ? "border-fg font-semibold text-fg"
                : "border-transparent font-medium text-fg-muted hover:text-fg",
            )}`}
          >
            Patrimônio
            {variacao != null && (
              <>
                {" · "}
                <span className={cn("tabular-nums", variacao >= 0 ? "text-pos-sobria" : "text-coral-sobria")}>
                  {formatPctComSinal(variacao, 1)}
                </span>
              </>
            )}
          </button>
        </div>

        {abaAtiva === "gastos" && (
          <div role="tabpanel" id="a2-panel-gastos" aria-labelledby="a2-tab-gastos">
            {historicoQuery.isError || refazendoHist ? (
              <EstadoQuadro
                erro
                texto="Não foi possível carregar o histórico de gastos."
                acao={
                  <Button
                    type="button"
                    size="sm"
                    aria-disabled={historicoQuery.isFetching || refazendoHist || undefined}
                    aria-busy={historicoQuery.isFetching || refazendoHist || undefined}
                    onClick={tentarHistorico}
                  >
                    Tentar de novo
                  </Button>
                }
              />
            ) : ultimo ? (
              <MiniBarrasSobria meses={meses} mediaGasto={mediaGasto} />
            ) : (
              <EstadoQuadro
                texto={historicoQuery.isLoading ? "Carregando…" : "Sem histórico de gastos."}
                carregando={historicoQuery.isLoading}
                acao={historicoQuery.isLoading ? undefined : <BotaoMaterializarHistorico />}
              />
            )}
          </div>
        )}

        {abaAtiva === "categorias" && (
          <div role="tabpanel" id="a2-panel-categorias" aria-labelledby="a2-tab-categorias">
            {categorias.length > 0 ? (
              <ReguasSobrias itens={categorias} />
            ) : (
              <EstadoQuadro texto="Defina metas no Orçamentos para comparar os gastos." />
            )}
          </div>
        )}

        {abaAtiva === "patrimonio" && (
          <div role="tabpanel" id="a2-panel-patrimonio" aria-labelledby="a2-tab-patrimonio">
            {evolucaoQuery.isError || refazendoEvol ? (
              <EstadoQuadro
                erro
                texto="Não foi possível carregar a evolução patrimonial."
                acao={
                  <Button
                    type="button"
                    size="sm"
                    aria-disabled={evolucaoQuery.isFetching || refazendoEvol || undefined}
                    aria-busy={evolucaoQuery.isFetching || refazendoEvol || undefined}
                    onClick={tentarEvolucao}
                  >
                    Tentar de novo
                  </Button>
                }
              />
            ) : variacao != null ? (
              <MiniLinhaSobria meses={patrimonio} />
            ) : (
              <EstadoQuadro
                texto={evolucaoQuery.isLoading ? "Carregando…" : "Sem evolução registrada ainda."}
                carregando={evolucaoQuery.isLoading}
                acao={evolucaoQuery.isLoading ? undefined : <BotaoAtualizarCotacoes />}
              />
            )}
          </div>
        )}

        {podeDetalhar && (
          <div className="mt-3.5">
            <button
              ref={botaoDetalharRef}
              type="button"
              aria-expanded={tabelaAberta}
              aria-controls={tabelaAberta ? "tabela-analise" : undefined}
              onClick={() => setTabelaAberta((v) => !v)}
              className="rounded-sm text-rotulo text-fg-muted underline decoration-hairline-strong underline-offset-4 transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
            >
              Detalhar tabela
            </button>
          </div>
        )}
      </div>

      {tabelaAberta && podeDetalhar && (
        <div
          id="tabela-analise"
          className="tabela-panel animate-entra border-t border-hairline bg-bg-elev px-7 pt-4 pb-5 motion-reduce:animate-none"
        >
          <div className="mx-auto max-w-container-analise">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <h3 id="tabela-analise-titulo" className="text-sm font-semibold text-fg">
                {TITULO_TABELA[abaAtiva]}
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                {abaAtiva === "patrimonio" && (
                  <button
                    type="button"
                    onClick={() => setValoresVisiveis((v) => !v)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-rotulo font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
                  >
                    {valoresVisiveis ? <EyeOff aria-hidden="true" className="size-4" /> : <Eye aria-hidden="true" className="size-4" />}
                    <span>{valoresVisiveis ? "Esconder valores" : "Mostrar valores"}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={fecharTabela}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-rotulo font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
                >
                  Fechar [Esc]
                </button>
              </div>
            </div>
            <table aria-labelledby="tabela-analise-titulo" className="w-full border-collapse text-rotulo">
              {abaAtiva === "gastos" && <TabelaGastos meses={meses} />}
              {abaAtiva === "categorias" && <TabelaCategorias itens={categorias} />}
              {abaAtiva === "patrimonio" && <TabelaPatrimonio meses={patrimonio} visivel={valoresVisiveis} />}
            </table>
          </div>
        </div>
      )}
    </section>
  );
});
