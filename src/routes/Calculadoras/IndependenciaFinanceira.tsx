import { memo, useMemo } from "react";
import { ticksDoEixoMeses } from "@/components/charts/eixoTempo";
import { GraficoSimulacao, type ReferenciaGrafico, type SerieGrafico } from "@/components/charts/GraficoSimulacao";
import { useCalculadora } from "@/hooks/useCalculadora";
import { useEstavel } from "@/hooks/useEstavel";
import { rotuloMes } from "@/lib/calculadoras";
import { formatCentavos, formatDuracao, formatPercentualBp, formatarEixoMeses } from "@/lib/format";
import type { IndependenciaEntrada, IndependenciaResultado } from "@/types/calculadoras";
import { BarraComposicao } from "./BarraComposicao";
import { Cenarios } from "./Cenarios";
import { CHAVES_INDEPENDENCIA, descreverIndependencia } from "./descricoesSimulacao";
import type { SimulacaoSalva } from "./historicoSimulacoes";
import { contaIndependencia } from "./contaArmada";
import { EntenderConta } from "./EntenderConta";
import { CascaCalculadora } from "./LayoutCalculadora";
import { Recentes } from "./Recentes";
import { EstadoCalculo, Gaveta, ResultadoPrincipal } from "./Resultado";
import type { Selo } from "./selo";
import { type CampoDaTela, SeusNumeros } from "./SeusNumeros";
import { algumTocado, restaurarCampos } from "./useCampo";
import { useEntradaIndependencia } from "./entradas";
import { useGravarSimulacao } from "./useHistoricoSimulacoes";
import { useSelo } from "./useSelo";
import { usePrivacidade } from "@/hooks/usePrivacidade";

const SERIES: SerieGrafico[] = [{ chave: "saldoCentavos", rotulo: "Patrimônio", cor: 1, area: true }];

/** Os campos na ordem original da tela (desempate das Alavancas), com a chave de cada um no contrato. */
function camposDaTela(
  { gasto, patrimonio, aporte, taxa, retirada }: ReturnType<typeof useEntradaIndependencia>["campos"],
  dicas: { gasto: string | undefined; patrimonio: string | undefined },
): CampoDaTela[] {
  return [
    {
      campo: gasto,
      chave: CHAVES_INDEPENDENCIA.gasto,
      id: "if-gasto",
      rotulo: "Seu gasto mensal",
      unidade: "R$",
      dica: dicas.gasto,
    },
    {
      campo: patrimonio,
      chave: CHAVES_INDEPENDENCIA.patrimonio,
      id: "if-patrimonio",
      rotulo: "Patrimônio atual",
      unidade: "R$",
      dica: dicas.patrimonio,
    },
    { campo: aporte, chave: CHAVES_INDEPENDENCIA.aporte, id: "if-aporte", rotulo: "Aporte mensal", unidade: "R$" },
    {
      campo: taxa,
      chave: CHAVES_INDEPENDENCIA.taxa,
      id: "if-taxa",
      rotulo: "Rendimento real",
      unidade: "%",
      porAno: true,
      dica: "acima da inflação",
    },
    {
      campo: retirada,
      chave: CHAVES_INDEPENDENCIA.retirada,
      id: "if-retirada",
      rotulo: "Taxa de retirada",
      unidade: "%",
      porAno: true,
      dica: "4% é a regra clássica",
      premissa: true,
    },
  ];
}

function quando(r: IndependenciaResultado): string {
  if (!r.alcancou || r.meses == null) return "Com esses números, não chega em 70 anos.";
  if (r.meses === 0) return "Você já chegou: a renda passiva cobre o gasto.";
  return `Você chega lá em ${formatDuracao(r.meses)}.`;
}

/** N1 e N2: selo + número mágico, e a frase do que ele paga e de quando você chega. */
const RespostaIndependencia = memo(function RespostaIndependencia({
  r,
  entrada,
  selo,
}: {
  r: IndependenciaResultado;
  /** Entrada que gerou `r`, não a que está sendo digitada. */
  entrada: IndependenciaEntrada | null;
  selo: Selo | undefined;
}) {
  usePrivacidade();
  return (
    <ResultadoPrincipal
      titulo="Seu número mágico"
      valor={formatCentavos(r.numeroMagicoCentavos)}
      selo={selo}
      destaqueSecundario={{
        rotulo: "Renda passiva hoje",
        valor: `${formatCentavos(r.rendaPassivaAtualCentavos)}/mês`,
        tom: "positivo",
      }}
    >
      <p>
        {entrada &&
          `É o patrimônio que paga ${formatCentavos(entrada.gastoMensalCentavos)} por mês para sempre, retirando ${formatPercentualBp(entrada.taxaRetiradaBp)} ao ano. `}
        {quando(r)}
      </p>
    </ResultadoPrincipal>
  );
});

/** N3 (Opção 3): barra de progresso rumo ao número mágico → gráfico imediato → memória de cálculo e nota no rodapé. */
const DetalheIndependencia = memo(function DetalheIndependencia({
  r,
  entrada,
}: {
  r: IndependenciaResultado;
  /** Entrada que gerou `r`, não a que está sendo digitada. */
  entrada: IndependenciaEntrada | null;
}) {
  usePrivacidade();
  const numeroMagico = r.numeroMagicoCentavos;
  const referencias = useMemo<ReferenciaGrafico[]>(
    () => [{ eixo: "y", valor: numeroMagico, rotulo: "número mágico" }],
    [numeroMagico],
  );
  const ultimoMes = r.serie[r.serie.length - 1]?.mes ?? 0;
  const formatarEixo = useMemo(() => formatarEixoMeses(ultimoMes), [ultimoMes]);
  const ticks = useMemo(() => ticksDoEixoMeses(ultimoMes), [ultimoMes]);
  const acumulado = Math.min(entrada?.patrimonioAtualCentavos ?? 0, numeroMagico);
  const falta = Math.max(0, numeroMagico - acumulado);

  return (
    <>
      <BarraComposicao
        titulo="Progresso rumo ao número mágico"
        segmentos={[
          { rotulo: "Já acumulado", valorCentavos: acumulado, cor: "serie-1" },
          { rotulo: "Falta juntar", valorCentavos: falta, cor: "serie-2" },
        ]}
      />
      <GraficoSimulacao
        titulo="Patrimônio rumo ao número mágico"
        dados={r.serie}
        chaveX="mes"
        formatarEixoX={formatarEixo}
        ticksX={ticks}
        formatarX={rotuloMes}
        series={SERIES}
        referencias={referencias}
      />
      <p className="text-xs text-fg-muted">
        Já alcançado:{" "}
        <span className="font-mono font-medium tabular-nums text-fg">{formatPercentualBp(r.percentualAtualBp)}</span>
        {" · "}Cobre{" "}
        <span className="font-mono font-medium tabular-nums text-fg">{formatPercentualBp(r.coberturaHojeBp)}</span> do
        seu gasto mensal
      </p>
      <EntenderConta contas={contaIndependencia(r, entrada)} />
      <Gaveta titulo="Sobre a regra dos 4%">
        <p>
          A regra dos 4% vem do Trinity Study, com dados do mercado americano do século XX — não é lei da natureza.
          Com juro real menor, muita gente usa 3% ou 3,5%: baixar a taxa aumenta bastante o patrimônio necessário.
        </p>
      </Gaveta>
    </>
  );
});

export function IndependenciaFinanceira() {
  const { campos, entrada, patrimonioReal, gastoReal, aguardandoGasto } = useEntradaIndependencia();
  const calculo = useCalculadora<IndependenciaEntrada, IndependenciaResultado>("calculadora_independencia", entrada);
  const r = calculo.data;
  const seloIndependencia = useSelo("independencia-financeira", calculo.entradaDoResultado, r);
  const { aoDesfocar, falhouGravar } = useGravarSimulacao({
    calculadora: "independencia_financeira",
    entrada,
    calculo,
    tocada: algumTocado(campos),
    resultado: (res: IndependenciaResultado) => ({ centavos: res.numeroMagicoCentavos, meses: res.alcancou ? res.meses : null }),
  });
  const restaurar = useEstavel((s: SimulacaoSalva) => restaurarCampos(campos, CHAVES_INDEPENDENCIA, s.entrada));

  return (
    <CascaCalculadora
      recentes={
        <Recentes calculadora="independencia_financeira" descrever={descreverIndependencia} aoRestaurar={restaurar} falhouGravar={falhouGravar} />
      }
      resposta={
        <EstadoCalculo
          temResultado={r !== undefined}
          erro={calculo.error}
          entradaInvalida={entrada === null && !aguardandoGasto}
          atualizando={calculo.isPlaceholderData || aguardandoGasto}
        >
          {r && <RespostaIndependencia r={r} entrada={calculo.entradaDoResultado} selo={seloIndependencia} />}
        </EstadoCalculo>
      }
      cenarios={<Cenarios calculadora="independencia-financeira" entrada={entrada} campo={campos.aporte} />}
      numeros={
        <SeusNumeros
          calculadora="independencia-financeira"
          campos={camposDaTela(campos, { gasto: gastoReal.dica, patrimonio: patrimonioReal.dica })}
          resumoPremissas={`Retirada ${campos.retirada.texto || "0"}%`}
        />
      }
      onBlur={aoDesfocar}
    >
      {r && <DetalheIndependencia r={r} entrada={calculo.entradaDoResultado} />}
    </CascaCalculadora>
  );
}
