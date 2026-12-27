import { memo, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { CurrencyCell } from "@/components/currency-cell/CurrencyCell";
import { ESTILO_NIVEL } from "@/components/charts/gastosComum";
import { SeletorPeriodoCapsula } from "@/components/periodo/SeletorPeriodoCapsula";
import { receitaComRendaExtra, useRendaDoAno } from "@/hooks/useRenda";
import { type TotalMes, useScanYearTotal } from "@/hooks/useScan";
import { mediaMensalCentavos } from "@/lib/contas";
import { classificarDesvio, type NivelDesvio } from "@/lib/desvioMedia";
import { formatCentavos, MESES_LABEL, ORDEM_MESES } from "@/lib/format";
import { mensagemErroExtrato } from "@/lib/mensagemErroExtrato";
import { cn } from "@/lib/utils";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import { categoriasDoAno } from "./categoriasDoAno";

const LETRAS_MESES = ["j", "f", "m", "a", "m", "j", "j", "a", "s", "o", "n", "d"] as const;

export interface VisaoDoAnoProps {
  ano: string | undefined;
  mesSelecionado: string | undefined;
  onAbrirMes: (mes: string) => void;
  hoje: Date;
  anosDisponiveis?: string[];
  onMudarAno?: (ano: string) => void;
}

interface ResumoAno {
  total: number;
  media: number | null;
  maior: { mes: string; total: number } | null;
}

const COR_DESVIO_CLASSE: Record<NivelDesvio, string> = {
  "muito-abaixo": "text-[var(--color-desvio-muito-abaixo)]",
  abaixo: "text-[var(--color-desvio-abaixo)]",
  "na-media": "text-[var(--color-desvio-na-media)]",
  acima: "text-[var(--color-desvio-acima)]",
  "muito-acima": "text-[var(--color-desvio-muito-acima)]",
};

function IndicadorDesvio({ total, media }: { total: number; media: number | null }) {
  const desvio = classificarDesvio(total, media);
  if (!desvio) return <span className="text-fg-subtle">—</span>;
  const estilo = ESTILO_NIVEL[desvio.nivel];
  return (
    <span
      className={cn("font-mono font-medium", COR_DESVIO_CLASSE[desvio.nivel])}
      title={`${desvio.pct}% ${estilo.rotulo}`}
    >
      <span aria-hidden="true">{estilo.seta}</span>
      <span className="sr-only">{desvio.pct}% {estilo.rotulo}</span>
    </span>
  );
}

/** Sobra ou falta do mês; sem receita conhecida não há saldo (o «—» é honesto, "R$ 0" enganaria). */
function saldoDoMes(receitaCentavos: number | null, despesasCentavos: number): number | null {
  return receitaCentavos === null ? null : receitaCentavos - despesasCentavos;
}

function SaldoDoMes({
  saldo,
  incompletoMotivo,
}: {
  saldo: number | null;
  incompletoMotivo?: string | null;
}) {
  if (saldo === null) {
    if (incompletoMotivo) {
      return (
        <span className="text-fg-subtle whitespace-nowrap" title={incompletoMotivo}>
          <span aria-hidden="true">—</span>
          <span className="sr-only">{incompletoMotivo}</span>
        </span>
      );
    }
    return <CurrencyCell centavos={null} />;
  }
  const sobra = saldo > 0;
  const falta = saldo < 0;
  return (
    <CurrencyCell
      centavos={saldo}
      className={cn("font-medium", sobra && "text-positive", falta && "text-negative")}
    />
  );
}

/** Navegação linear por teclado entre botões irmãos de um contêiner. */
function moverFocoLinear(
  evento: KeyboardEvent<HTMLElement>,
  seletor: string,
  teclaAnterior: string,
  teclaProxima: string,
) {
  if (evento.altKey || evento.ctrlKey || evento.metaKey || evento.shiftKey) return;
  const botoes = Array.from(evento.currentTarget.querySelectorAll<HTMLElement>(seletor));
  const atual = botoes.indexOf(evento.target as HTMLElement);
  if (atual < 0) return;
  const destino =
    evento.key === teclaProxima
      ? atual + 1
      : evento.key === teclaAnterior
        ? atual - 1
        : evento.key === "Home"
          ? 0
          : evento.key === "End"
            ? botoes.length - 1
            : null;
  if (destino == null) return;
  evento.preventDefault();
  botoes[Math.max(0, Math.min(destino, botoes.length - 1))]?.focus();
}

/** ↑/↓/Home/End entre os meses que abrem o Extrato (os com conta). */
function moverFocoEntreMeses(evento: KeyboardEvent<HTMLTableSectionElement>) {
  moverFocoLinear(evento, "[data-abrir-mes]", "ArrowUp", "ArrowDown");
}

/** ←/→/Home/End entre as 12 barras de mês. */
function moverFocoEntreBarras(evento: KeyboardEvent<HTMLDivElement>) {
  moverFocoLinear(evento, "button[data-mes]", "ArrowLeft", "ArrowRight");
}

/** Média e "maior mês" só olham mês com conta: mês sem lançamento não é
 * "mês de R$ 0" e puxaria a média para baixo. */
function resumir(dados: Record<string, TotalMes> | undefined): ResumoAno {
  const meses = Object.entries(dados ?? {}).filter(([, t]) => t.contas > 0);
  const total = meses.reduce((soma, [, t]) => soma + t.total, 0);
  const maior = meses.reduce<ResumoAno["maior"]>(
    (atual, [mes, t]) => (atual === null || t.total > atual.total ? { mes, total: t.total } : atual),
    null,
  );
  return { total, media: mediaMensalCentavos(dados), maior };
}

/**
 * Resumo anual a partir de `scan_year_total` — mesma varredura do Extrato,
 * agregada no Rust, então o total de um mês aqui nunca diverge da tabela
 * daquele mês. Herói, barra e cartões por categoria à vista; a tabela mês a
 * mês fica recolhida. Nela, clicar num mês com contas abre o Extrato dele;
 * pelo teclado, ↑/↓ andam entre esses meses e Enter abre.
 */
export const VisaoDoAno = memo(function VisaoDoAno({
  ano,
  mesSelecionado,
  onAbrirMes,
  hoje,
  anosDisponiveis,
  onMudarAno,
}: VisaoDoAnoProps) {
  usePrivacidade();
  const queryClient = useQueryClient();
  const dia = hoje.toDateString();
  const diaVisto = useRef(dia);
  useEffect(() => {
    if (diaVisto.current === dia) return;
    diaVisto.current = dia;
    void queryClient.invalidateQueries({ queryKey: ["scan", "year-total", ano] });
    void queryClient.invalidateQueries({ queryKey: ["renda", "ano"] });
  }, [dia, ano, queryClient]);

  const yearTotalQuery = useScanYearTotal(ano);
  const dados = yearTotalQuery.data;
  const resumo = useMemo(() => resumir(dados), [dados]);
  const porCategoria = useMemo(() => categoriasDoAno(dados), [dados]);
  const [mesAMesAberto, setMesAMesAberto] = useState(false);
  const idMesAMes = useId();
  // A receita de cada mês vem do Rust (`renda_do_ano`): base (`totalCentavos`) + `rendaExtraCentavos` (nunca só a extra).
  const rendaQuery = useRendaDoAno(ano);
  const [ultimoErroRenda, setUltimoErroRenda] = useState<unknown>(null);
  useEffect(() => {
    if (rendaQuery.error) setUltimoErroRenda(rendaQuery.error);
    else if (rendaQuery.isSuccess) setUltimoErroRenda(null);
  }, [rendaQuery.error, rendaQuery.isSuccess]);
  const mostrandoErroRenda =
    !yearTotalQuery.isError &&
    (rendaQuery.isError || (rendaQuery.isFetching && rendaQuery.errorUpdateCount > 0 && !rendaQuery.data));
  const receitaPorMes = useMemo(() => {
    const mapa = new Map<string, number | null>();
    if (Array.isArray(rendaQuery.data)) {
      for (const linha of rendaQuery.data) {
        mapa.set(linha.mes, receitaComRendaExtra(linha));
      }
    }
    return mapa;
  }, [rendaQuery.data]);

  const anoInt = ano ? parseInt(ano, 10) : hoje.getFullYear();
  const anoAtual = hoje.getFullYear();
  const mesAtualIndice = hoje.getMonth();
  const maiorTotal = resumo.maior?.total ?? 0;
  const totalContasAno = Object.values(dados ?? {}).reduce((soma, t) => soma + (t?.contas ?? 0), 0);
  const mesesSemValor = Object.values(dados ?? {}).filter((t) => t.pendentes > 0).length;

  return (
    <div className="flex flex-col gap-4">
      {/* Resumo textual acessível em sr-only */}
      {!yearTotalQuery.isLoading && !yearTotalQuery.isError && (
        <p className="sr-only">
          {`Resumo do ano ${anoInt}: total ${formatCentavos(resumo.total)}, média ${
            resumo.media != null ? `${formatCentavos(resumo.media)} por mês` : "não calculada"
          }${resumo.maior ? `, maior gasto em ${MESES_LABEL[resumo.maior.mes]}` : ""}.`}
        </p>
      )}

      {/* Linha [calendário único (modo ano) · total do ano grande · média · mais caro] */}
      <div className="flex flex-wrap items-center gap-4 border-b border-border pb-4">
        <SeletorPeriodoCapsula
          modo="ano"
          valor={{ ano: String(anoInt) }}
          anosDisponiveis={anosDisponiveis}
          onEscolher={(alvo) => onMudarAno?.(alvo.ano)}
          hoje={hoje}
        />
        {yearTotalQuery.isLoading ? (
          <p role="status" className="text-sm text-fg-muted">Carregando resumo do ano…</p>
        ) : yearTotalQuery.isError ? (
          <p role="alert" className="text-sm text-negative">Erro ao carregar o ano: {mensagemErroExtrato(yearTotalQuery.error)}</p>
        ) : (
          <>
            <div className="font-mono text-2xl font-semibold tabular-nums tracking-tight text-fg">
              <span className="sr-only">Gasto no ano</span>
              <CurrencyCell centavos={resumo.total} />
            </div>
            <div className="flex flex-wrap items-center text-sm text-fg-muted gap-x-1.5">
              <span>média {resumo.media != null ? `${formatCentavos(resumo.media)}/mês` : "—"}</span>
              {resumo.maior && (
                <>
                  <span>·</span>
                  <span>
                    mais caro: {(MESES_LABEL[resumo.maior.mes] ?? resumo.maior.mes).toLocaleLowerCase("pt-BR")}
                  </span>
                </>
              )}
              {mesesSemValor > 0 && (
                <>
                  <span>·</span>
                  <span className="inline-flex items-center gap-1 text-warning">
                    <TriangleAlert className="size-3.5" aria-hidden />
                    {mesesSemValor} {mesesSemValor === 1 ? "mês com conta sem valor" : "meses com conta sem valor"}
                  </span>
                </>
              )}
            </div>
          </>
        )}
      </div>

      {yearTotalQuery.isLoading ? null : yearTotalQuery.isError ? null : (
        <>
          {/* 12 colunas com altura proporcional ao gasto (os 12 meses como herói) */}
          <div className="flex flex-col gap-1.5 pt-2">
            <div
              role="region"
              aria-label="Gastos mês a mês"
              onKeyDown={moverFocoEntreBarras}
              className="flex h-[100px] items-end gap-2"
            >
              {ORDEM_MESES.map((chaveMes, i) => {
                const t = dados?.[chaveMes];
                const temContas = Boolean(t && t.contas > 0);
                const totalCentavos = t?.total ?? 0;
                const semDados = !temContas || totalCentavos === 0;
                const ehMaior = Boolean(resumo.maior && resumo.maior.mes === chaveMes && resumo.maior.total > 0);
                const ehAtual = anoInt === anoAtual && i === mesAtualIndice;
                const ehFuturo = anoInt > anoAtual || (anoInt === anoAtual && i > mesAtualIndice);
                const alturaPct = maiorTotal > 0 && totalCentavos > 0
                  ? Math.max(4, Math.round((totalCentavos / maiorTotal) * 100))
                  : 0;
                const rotuloMes = MESES_LABEL[chaveMes]?.toLowerCase() ?? chaveMes.toLowerCase();
                const rotuloAcessivel = `${rotuloMes} ${anoInt} · ${semDados ? "sem lançamentos" : formatCentavos(totalCentavos)}${
                  ehMaior ? " · maior gasto" : ""
                }${ehAtual ? " · mês atual" : ""}${ehFuturo ? " · mês futuro" : ""}`;

                return (
                  <button
                    key={chaveMes}
                    type="button"
                    data-mes={chaveMes}
                    data-pico={ehMaior ? "true" : undefined}
                    data-maior-gasto={ehMaior ? "true" : undefined}
                    data-mes-atual={ehAtual ? "true" : undefined}
                    data-atual={ehAtual ? "true" : undefined}
                    data-futuro={ehFuturo ? "true" : undefined}
                    data-sem-dados={semDados ? "true" : undefined}
                    aria-current={ehAtual ? "date" : undefined}
                    aria-label={rotuloAcessivel}
                    title={rotuloAcessivel}
                    onClick={() => onAbrirMes(chaveMes)}
                    className="group flex h-full flex-1 flex-col items-center justify-end rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-cta/60"
                  >
                    <div
                      style={{ height: semDados ? "0%" : `${alturaPct}%` }}
                      className={cn(
                        "w-full rounded-sm transition-all",
                        semDados && "bg-transparent",
                        !semDados && ehMaior && "bg-[var(--color-serie-1)]",
                        !semDados && !ehMaior && ehAtual && "bg-surface-active outline outline-1 outline-border",
                        !semDados && !ehMaior && !ehAtual && ehFuturo && "bg-surface-hover/40",
                        !semDados && !ehMaior && !ehAtual && !ehFuturo && "bg-surface-active group-hover:bg-surface-hover",
                      )}
                    />
                  </button>
                );
              })}
            </div>
            <div aria-hidden="true" className="flex gap-2 text-center text-xs text-fg-muted">
              {LETRAS_MESES.map((letra, idx) => (
                <span key={idx} className="flex-1">
                  {letra}
                </span>
              ))}
            </div>
          </div>

          {/* Categorias em lista com barra horizontal proporcional à maior */}
          {porCategoria.categorias.length === 0 ? (
            <p className="text-sm text-fg-muted">Nenhuma conta com valor neste ano.</p>
          ) : (
            <ul aria-label="Gasto por categoria" className="flex flex-col gap-2 my-2">
              {porCategoria.categorias.map((c) => {
                const maiorCat = porCategoria.categorias[0]?.total ?? 1;
                const pct = maiorCat > 0 ? Math.round((c.total / maiorCat) * 100) : 0;
                return (
                  <li key={c.chave} className="flex items-center gap-3 text-sm">
                    <span className="w-28 truncate font-normal text-fg" title={c.rotulo}>
                      {c.rotulo}
                    </span>
                    <div aria-hidden="true" className="flex-1 max-w-xs h-2 rounded-full bg-surface-hover overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[var(--color-serie-1)]"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <CurrencyCell centavos={c.total} className="font-mono text-sm tabular-nums text-fg" />
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      {!yearTotalQuery.isLoading && !yearTotalQuery.isError && (
        <div>
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={mesAMesAberto}
            aria-controls={idMesAMes}
            onClick={() => setMesAMesAberto((aberto) => !aberto)}
          >
            <ChevronDown
              aria-hidden
              className={cn("transition-transform duration-150 motion-reduce:transition-none", mesAMesAberto && "rotate-180")}
            />
            Ver mês a mês
          </Button>
        </div>
      )}

      <div id={idMesAMes}>
        {mostrandoErroRenda && (
          <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 text-sm text-negative">
            <span>Não foi possível carregar a receita do ano: {mensagemErroExtrato(rendaQuery.error ?? ultimoErroRenda)}</span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              aria-disabled={rendaQuery.isFetching}
              aria-busy={rendaQuery.isFetching || undefined}
              onClick={() => !rendaQuery.isFetching && void rendaQuery.refetch()}
            >
              Tentar de novo
            </Button>
          </div>
        )}
        {mesAMesAberto && (
          <Table>
            <TableHeader>
              <TableRow className="border-border">
                <TableHead scope="col" className="text-fg-muted">Mês</TableHead>
                <TableHead scope="col" className="text-right text-fg-muted">Total</TableHead>
                <TableHead scope="col" className="text-right text-fg-muted">Receita</TableHead>
                <TableHead scope="col" className="text-right text-fg-muted">Saldo</TableHead>
                <TableHead scope="col" className="text-center text-fg-muted">vs. média</TableHead>
                <TableHead scope="col" className="text-right text-fg-muted">Contas</TableHead>
                <TableHead scope="col" className="text-fg-muted">Apuração</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody onKeyDown={moverFocoEntreMeses}>
              {Object.keys(MESES_LABEL).map((mes) => {
                const t = dados?.[mes];
                const semDados = !t || t.contas === 0;
                const selecionado = mes === mesSelecionado;
                const indiceMes = ORDEM_MESES.indexOf(mes as (typeof ORDEM_MESES)[number]);
                const ehFuturo = anoInt > anoAtual || (anoInt === anoAtual && indiceMes > mesAtualIndice);
                const receita = receitaPorMes.get(String(indiceMes + 1).padStart(2, "0")) ?? null;
                const saldo = semDados || (t && t.pendentes > 0) ? null : saldoDoMes(receita, t.total);
                const pct = maiorTotal > 0 && t && t.total > 0 ? Math.min(100, Math.round((t.total / maiorTotal) * 100)) : 0;

                return (
                  <TableRow
                    key={mes}
                    className={selecionado ? "border-border bg-surface-hover" : "border-border"}
                    aria-current={selecionado ? "date" : undefined}
                  >
                    <TableHead scope="row" className="font-normal">
                      {semDados ? (
                        <span className="text-fg-muted">{MESES_LABEL[mes]}</span>
                      ) : (
                        <button
                          type="button"
                          data-abrir-mes=""
                          className="inline-flex min-h-6 items-center gap-1 rounded-sm py-0.5 text-fg underline-offset-4 outline-none hover:underline focus-visible:underline focus-visible:ring-2 focus-visible:ring-cta/60"
                          onClick={() => onAbrirMes(mes)}
                          title={`Abrir o extrato de ${MESES_LABEL[mes]}`}
                        >
                          <span>{MESES_LABEL[mes]}</span>
                          <span aria-hidden="true" className="text-fg-muted">→</span>
                        </button>
                      )}
                    </TableHead>
                    <TableCell className="text-right">
                      {semDados ? (
                        <span className="text-fg-subtle">—</span>
                      ) : (
                        <div className="flex flex-col items-end gap-1">
                          <CurrencyCell centavos={t.total} />
                          <div className="h-1 w-16 overflow-hidden rounded-full bg-surface-hover">
                            <div
                              className="h-full bg-[var(--color-serie-1)]"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <CurrencyCell centavos={receita} />
                    </TableCell>
                    <TableCell className="text-right">
                      <SaldoDoMes
                        saldo={saldo}
                        incompletoMotivo={
                          rendaQuery.isError
                            ? "Não foi possível carregar a receita do ano"
                            : t && t.pendentes > 0
                              ? `Saldo incompleto: ${t.pendentes} conta(s) sem valor`
                              : null
                        }
                      />
                    </TableCell>
                    <TableCell className="text-center">
                      {semDados ? (
                        <span className="text-fg-subtle">—</span>
                      ) : (
                        <IndicadorDesvio total={t.total} media={resumo.media} />
                      )}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">{t?.contas ?? 0}</TableCell>
                    <TableCell>
                      {semDados ? (
                        ehFuturo ? (
                          <span className="text-fg-subtle">—</span>
                        ) : (
                          <span className="text-fg-muted">Sem lançamentos</span>
                        )
                      ) : t.pendentes > 0 ? (
                        <span className="text-warning">{t.pendentes} sem valor</span>
                      ) : (
                        <span className="text-fg-muted">Apurado</span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
            <TableFooter className="border-t border-border bg-transparent font-medium">
              <TableRow className="border-0 hover:bg-transparent">
                <TableHead scope="row" className="font-semibold text-fg">Total</TableHead>
                <TableCell className="text-right font-mono font-semibold tabular-nums text-fg">
                  {formatCentavos(resumo.total)}
                </TableCell>
                <TableCell />
                <TableCell />
                <TableCell />
                <TableCell className="text-right font-mono font-semibold tabular-nums text-fg">
                  {totalContasAno}
                </TableCell>
                <TableCell />
              </TableRow>
            </TableFooter>
          </Table>
        )}
      </div>
    </div>
  );
});
