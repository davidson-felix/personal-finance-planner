import { memo, useEffect, useMemo, useRef, useState } from "react";
import { GraficoSimulacao, type SerieGrafico } from "@/components/charts/GraficoSimulacao";
import { Button } from "@/components/ui/button";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { useConversorHistorico, type PeriodoCambio } from "@/hooks/useConversor";
import { formatPercentualBp, formatVencimento } from "@/lib/format";
import { formatarTaxa, serieDoPar, variacaoBp } from "@/lib/moedas";
import { Segmentado } from "./Segmentado";

/** Uma série só: a cotação do par (não a de cada moeda contra o real). */
const SERIE_PAR: SerieGrafico[] = [{ chave: "taxaNanos", rotulo: "Cotação", cor: 1, area: true }];

/** 30 dias vem do cache do dia (funciona com o banco vazio); os demais, do histórico do banco. */
const PERIODOS: readonly { valor: PeriodoCambio; rotulo: string }[] = [
  { valor: "30d", rotulo: "30 dias" },
  { valor: "6m", rotulo: "6 meses" },
  { valor: "1a", rotulo: "1 ano" },
  { valor: "tudo", rotulo: "Tudo" },
];

/** Como o período entra no título do gráfico e na frase da variação. */
const TEXTO_PERIODO: Record<PeriodoCambio, { titulo: string; frase: string }> = {
  "30d": { titulo: "últimos 30 dias", frase: "Em 30 dias" },
  "6m": { titulo: "últimos 6 meses", frase: "Em 6 meses" },
  "1a": { titulo: "último ano", frase: "Em 1 ano" },
  tudo: { titulo: "todo o histórico", frase: "Em todo o histórico" },
};

const dataCompleta = (iso: string | undefined) => formatVencimento(iso ?? null, { comAno: true }) ?? "";

/**
 * Tendência do par escolhido — só das duas moedas selecionadas. O período
 * é cortado por data no Rust (dias corridos, não "N cotações"). Se o
 * histórico começa depois do início do período, a tela diz desde quando
 * há dado — nunca completa o gráfico com ponto inventado.
 */
export const TendenciaDoPar = memo(function TendenciaDoPar({ de, para }: { de: string; para: string }) {
  const [periodo, setPeriodo] = useState<PeriodoCambio>("30d");
  const raiz = useRef<HTMLDivElement>(null);
  const botaoTentarRef = useRef<HTMLButtonElement>(null);
  const parAtualRef = useRef({ de, para });
  useEffect(() => {
    parAtualRef.current = { de, para };
  }, [de, para]);
  const travarTentativa = useTravaDeEnvio();
  const historicoDe = useConversorHistorico(de, periodo);
  const historicoPara = useConversorHistorico(para, periodo);
  const pontos = useMemo(
    () =>
      serieDoPar(
        de === "BRL" ? null : (historicoDe.data?.pontos ?? []),
        para === "BRL" ? null : (historicoPara.data?.pontos ?? []),
      ),
    [de, para, historicoDe.data, historicoPara.data],
  );

  // Formatadores estáveis entre renders: `GraficoSimulacao` é memoizado.
  const formatarEixo = useMemo(() => (dia: number) => formatVencimento(pontos[dia]?.data ?? null) ?? "", [pontos]);
  const formatarDia = useMemo(() => (dia: number) => dataCompleta(pontos[dia]?.data), [pontos]);

  if (de === para) return null;
  const texto = TEXTO_PERIODO[periodo];

  // Sem dado prévio nos erros em voo, a busca volta a "carregando" e o botão desmonta no clique:
  // o foco vai antes ao bloco da tendência. Com dado prévio, o botão fica montado e só move após sucesso.
  function tentarDeNovo() {
    if ((de !== "BRL" && historicoDe.isFetching) || (para !== "BRL" && historicoPara.isFetching)) return;
    const vaiDesmontar =
      (de !== "BRL" && historicoDe.isError && historicoDe.data === undefined) ||
      (para !== "BRL" && historicoPara.isError && historicoPara.data === undefined);
    travarTentativa((liberar) => {
      if (vaiDesmontar) raiz.current?.focus();
      const pendentes: Promise<{ isError: boolean }>[] = [];
      if (de !== "BRL" && historicoDe.isError) pendentes.push(historicoDe.refetch());
      if (para !== "BRL" && historicoPara.isError) pendentes.push(historicoPara.refetch());
      if (pendentes.length === 0) {
        liberar();
        return;
      }
      void Promise.allSettled(pendentes)
        .then((resultados) => {
          const focoLivre =
            document.activeElement === document.body || document.activeElement === botaoTentarRef.current;
          const mesmoPar = parAtualRef.current.de === de && parAtualRef.current.para === para;
          if (
            !vaiDesmontar &&
            focoLivre &&
            mesmoPar &&
            resultados.every((r) => r.status === "fulfilled" && !r.value.isError)
          ) {
            raiz.current?.focus();
          }
        })
        .finally(liberar);
    });
  }

  /** Sem histórico no período longo: volta aos 30 dias (cache do dia, existe mesmo com o banco vazio). */
  function verTrintaDias() {
    setPeriodo("30d");
    raiz.current?.focus();
  }
  const historicoCurto =
    (de !== "BRL" && historicoDe.data?.historicoDesde != null) ||
    (para !== "BRL" && historicoPara.data?.historicoDesde != null);
  const carregando = historicoDe.isLoading || historicoPara.isLoading;
  const temErro = (de !== "BRL" && historicoDe.isError) || (para !== "BRL" && historicoPara.isError);
  const emVoo = temErro ? (de !== "BRL" && historicoDe.isFetching) || (para !== "BRL" && historicoPara.isFetching) : false;
  const semHistorico = !carregando && !temErro && pontos.length < 2;
  const textoStatus = carregando
    ? "Carregando o histórico…"
    : semHistorico
      ? "Sem histórico neste período para este par."
      : "";

  return (
    <div
      ref={raiz}
      tabIndex={-1}
      role="group"
      aria-label={`Tendência de ${de} em ${para}`}
      aria-busy={carregando || emVoo || undefined}
      className="flex flex-col gap-2 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-cta/60"
    >
      <div className="flex">
        <Segmentado rotulo="Período do gráfico" opcoes={PERIODOS} valor={periodo} onChange={setPeriodo} />
      </div>
      <p role="status" className={carregando || semHistorico ? "text-sm text-fg-muted" : "sr-only"}>
        {textoStatus}
      </p>
      {!carregando && temErro ? (
        <div className="flex flex-col gap-2">
          <p role="alert" className="text-sm text-negative">Não foi possível carregar o histórico deste par.</p>
          <Button
            ref={botaoTentarRef}
            variant="outline"
            size="sm"
            className="self-start border-field-border focus-visible:ring-2 focus-visible:ring-cta/60"
            aria-disabled={emVoo || undefined}
            onClick={tentarDeNovo}
          >
            Tentar de novo
          </Button>
        </div>
      ) : semHistorico ? (
        periodo !== "30d" && (
          <Button variant="outline" size="sm" className="self-start border-field-border focus-visible:ring-2 focus-visible:ring-cta/60" onClick={verTrintaDias}>
            Ver os últimos 30 dias
          </Button>
        )
      ) : !carregando ? (
        <GraficoDoPar
          de={de}
          para={para}
          pontos={pontos}
          texto={texto}
          historicoCurto={historicoCurto}
          formatarEixo={formatarEixo}
          formatarDia={formatarDia}
        />
      ) : null}
    </div>
  );
});

function GraficoDoPar({
  de,
  para,
  pontos,
  texto,
  historicoCurto,
  formatarEixo,
  formatarDia,
}: {
  de: string;
  para: string;
  pontos: ReturnType<typeof serieDoPar>;
  texto: { titulo: string; frase: string };
  historicoCurto: boolean;
  formatarEixo: (dia: number) => string;
  formatarDia: (dia: number) => string;
}) {
  const variacao = variacaoBp(pontos);
  return (
    <>
      {variacao != null && (
        <p className="text-sm text-fg-muted">
          {texto.frase}, 1 {de} foi de {formatarTaxa(pontos[0].taxaNanos)} para{" "}
          {formatarTaxa(pontos[pontos.length - 1].taxaNanos)} {para} —{" "}
          <span className="font-mono tabular-nums text-fg">{formatPercentualBp(variacao, 2, { comSinal: true })}</span>.
        </p>
      )}
      {historicoCurto && <p className="text-xs text-fg-muted">Histórico desde {dataCompleta(pontos[0].data)}</p>}
      <GraficoSimulacao
        titulo={`1 ${de} em ${para}, ${texto.titulo}`}
        dados={pontos}
        chaveX="dia"
        formatarEixoX={formatarEixo}
        formatarX={formatarDia}
        series={SERIE_PAR}
        formatarValor={formatarTaxa}
        formatarEixoY={formatarTaxa}
        eixoYDoMenorValor
      />
    </>
  );
}
