import { memo, useMemo } from "react";
import { ticksDoEixoMeses } from "@/components/charts/eixoTempo";
import { GraficoSimulacao, type ReferenciaGrafico } from "@/components/charts/GraficoSimulacao";
import { useSeriesVisiveis } from "@/components/charts/useSeriesVisiveis";
import { useCalculadora } from "@/hooks/useCalculadora";
import { useEstavel } from "@/hooks/useEstavel";
import { useTaxasReferencia } from "@/hooks/useTaxasReferencia";
import { rotuloMes } from "@/lib/calculadoras";
import { formatCentavos, formatDuracao, formatarEixoMeses } from "@/lib/format";
import type { JurosCompostosEntrada, JurosCompostosResultado, TaxasReferencia } from "@/types/calculadoras";
import { type CampoDaTela, SeusNumeros } from "./SeusNumeros";
import { BarraComposicao } from "./BarraComposicao";
import { Cenarios } from "./Cenarios";
import { CHAVES_JUROS, descreverJuros } from "./descricoesSimulacao";
import { FontesTaxas } from "./FontesTaxas";
import type { SimulacaoSalva } from "./historicoSimulacoes";
import { contaJuros } from "./contaArmada";
import { EntenderConta } from "./EntenderConta";
import { CascaCalculadora } from "./LayoutCalculadora";
import { Recentes } from "./Recentes";
import { EstadoCalculo, Gaveta, ResultadoPrincipal } from "./Resultado";
import type { Selo } from "./selo";
import { type EstadoTaxas, frasesComparacao, montarSeriesJuros } from "./seriesJuros";
import { algumTocado, restaurarCampos } from "./useCampo";
import { useEntradaJuros } from "./entradas";
import { useGravarSimulacao } from "./useHistoricoSimulacoes";
import { useSelo } from "./useSelo";
import { usePrivacidade } from "@/hooks/usePrivacidade";


/** Chave do `localStorage` com as séries ligadas neste gráfico. */
const ID_GRAFICO = "juros-compostos";

/** Entrada do cálculo: a do usuário mais as taxas oficiais do dia, quando vieram. */
function comTaxas(entrada: JurosCompostosEntrada | null, taxas: TaxasReferencia | undefined): JurosCompostosEntrada | null {
  if (!entrada) return null;
  return {
    ...entrada,
    ...(taxas?.cdi && { cdiAnualMicroPct: taxas.cdi.valorMicroPct }),
    ...(taxas?.poupanca && { poupancaMensalMicroPct: taxas.poupanca.valorMicroPct }),
  };
}

/** Os campos na ordem da tela (Opção 3): período, rendimento, aporte mensal, aporte inicial; inflação em premissas. */
function camposDaTela({ inicial, aporte, taxa, prazo, inflacao }: ReturnType<typeof useEntradaJuros>["campos"]): CampoDaTela[] {
  return [
    { campo: prazo, chave: CHAVES_JUROS.prazo, id: "jc-anos", rotulo: "Período", unidade: "anos", dica: "até 100 anos" },
    { campo: taxa, chave: CHAVES_JUROS.taxa, id: "jc-taxa", rotulo: "Rendimento", unidade: "%", porAno: true },
    { campo: aporte, chave: CHAVES_JUROS.aporte, id: "jc-aporte", rotulo: "Aporte mensal", unidade: "R$" },
    { campo: inicial, chave: CHAVES_JUROS.inicial, id: "jc-inicial", rotulo: "Aporte inicial", unidade: "R$" },
    {
      campo: inflacao,
      chave: CHAVES_JUROS.inflacao,
      id: "jc-inflacao",
      rotulo: "Inflação",
      unidade: "%",
      porAno: true,
      dica: "para mostrar o valor em dinheiro de hoje",
      premissa: true,
    },
  ];
}

/** Props do gráfico estáveis entre teclas: `GraficoSimulacao` é memoizado. */
function useGraficoJuros(r: JurosCompostosResultado | undefined, estado: EstadoTaxas) {
  const { carregando, taxas } = estado;
  const series = useMemo(() => montarSeriesJuros({ carregando, taxas }, r), [carregando, taxas, r]);
  const visibilidade = useSeriesVisiveis(series, ID_GRAFICO);
  const ultimoMes = r?.serie[r.serie.length - 1]?.mes ?? 0;
  const formatarEixo = useMemo(() => formatarEixoMeses(ultimoMes), [ultimoMes]);
  const ticks = useMemo(() => ticksDoEixoMeses(ultimoMes), [ultimoMes]);
  const mesInflexao = r?.mesInflexao ?? null;
  const referencias = useMemo<ReferenciaGrafico[]>(
    () => (mesInflexao != null ? [{ eixo: "x", valor: mesInflexao, rotulo: "juros > aporte" }] : []),
    [mesInflexao],
  );
  return useMemo(
    () => ({ series, visibilidade, formatarEixo, ticks, referencias }),
    [series, visibilidade, formatarEixo, ticks, referencias],
  );
}

type Grafico = ReturnType<typeof useGraficoJuros>;

/** N1 e N2: selo + saldo final, e a frase de quem fez o dinheiro (você ou os juros). */
const RespostaJuros = memo(function RespostaJuros({
  r,
  selo,
  visiveis,
}: {
  r: JurosCompostosResultado;
  selo: Selo | undefined;
  visiveis: Grafico["visibilidade"]["visiveis"];
}) {
  usePrivacidade();
  return (
    <ResultadoPrincipal
      titulo="Saldo ao final"
      valor={formatCentavos(r.saldoFinalCentavos)}
      selo={selo}
      destaqueSecundario={{
        rotulo: "Em dinheiro de hoje",
        valor: formatCentavos(r.saldoRealCentavos),
        tom: r.saldoRealCentavos >= r.totalAportadoCentavos ? "positivo" : "neutro",
      }}
    >
      <p>
        Você coloca {formatCentavos(r.totalAportadoCentavos)}. Os juros fazem {formatCentavos(r.totalJurosCentavos)}.
      </p>
      {frasesComparacao(r, visiveis).map((frase) => (
        <span key={frase} className="block text-xs tabular-nums text-fg-muted">
          {frase}
        </span>
      ))}
    </ResultadoPrincipal>
  );
});

/** N3 (Opção 3): barra proporcional → gráfico imediato → rodapé discreto com memória de cálculo sob demanda. */
const DetalheJuros = memo(function DetalheJuros({
  r,
  taxas,
  grafico: { series, visibilidade, formatarEixo, ticks, referencias },
}: {
  r: JurosCompostosResultado;
  taxas: TaxasReferencia | undefined;
  grafico: Grafico;
}) {
  usePrivacidade();
  return (
    <>
      <BarraComposicao
        titulo="Composição do saldo"
        segmentos={[
          { rotulo: "Seu aporte", valorCentavos: r.totalAportadoCentavos, cor: "serie-2" },
          { rotulo: "Juros compostos", valorCentavos: r.totalJurosCentavos, cor: "serie-1" },
        ]}
      />
      <GraficoSimulacao
        titulo="Evolução do saldo"
        dados={r.serie}
        chaveX="mes"
        formatarEixoX={formatarEixo}
        ticksX={ticks}
        formatarX={rotuloMes}
        series={series}
        referencias={referencias}
        visibilidade={visibilidade}
      />
      <p className="text-xs text-fg-muted">
        Juros passam o aporte:{" "}
        <span className="font-mono font-medium tabular-nums text-fg">
          {r.mesInflexao == null ? "não neste prazo" : formatDuracao(r.mesInflexao)}
        </span>
      </p>
      <FontesTaxas taxas={taxas} visiveis={visibilidade.visiveis} />
      <EntenderConta contas={contaJuros(r)} />
      <Gaveta titulo="O que é o ponto de inflexão">
        <p>
          {r.mesInflexao == null
            ? "Não chega nesse período — o rendimento do mês nunca passa o aporte."
            : `Em ${formatDuracao(r.mesInflexao)}, o rendimento do mês passa o seu aporte: daí em diante o dinheiro trabalha mais que você.`}
        </p>
      </Gaveta>
    </>
  );
});

export function JurosCompostos({ ativa = true }: { ativa?: boolean }) {
  const { campos, entrada } = useEntradaJuros();
  const consultaTaxas = useTaxasReferencia(ativa);
  const carregandoTaxas = consultaTaxas.isPending && ativa;
  const taxas = consultaTaxas.data;
  const calculo = useCalculadora<JurosCompostosEntrada, JurosCompostosResultado>(
    "calculadora_juros_compostos",
    comTaxas(entrada, taxas),
  );
  const r = calculo.data;
  // A frase de comparação (acima) e o gráfico (abaixo) leem as mesmas séries ligadas.
  const estadoTaxas = useMemo<EstadoTaxas>(() => ({ carregando: carregandoTaxas, taxas }), [carregandoTaxas, taxas]);
  const grafico = useGraficoJuros(r, estadoTaxas);
  const { aoDesfocar, falhouGravar } = useGravarSimulacao({
    calculadora: "juros_compostos",
    // Grava só o que o usuário digitou: a taxa do dia não entra no "Recentes".
    entrada,
    calculo,
    tocada: algumTocado(campos),
    resultado: (res: JurosCompostosResultado) => ({ centavos: res.saldoFinalCentavos, meses: null }),
  });
  const seloJuros = useSelo("juros-compostos", calculo.entradaDoResultado, r);
  const restaurar = useEstavel((s: SimulacaoSalva) => restaurarCampos(campos, CHAVES_JUROS, s.entrada));

  return (
    <CascaCalculadora
      recentes={
        <Recentes calculadora="juros_compostos" descrever={descreverJuros} aoRestaurar={restaurar} falhouGravar={falhouGravar} />
      }
      resposta={
        <EstadoCalculo
          temResultado={r !== undefined}
          erro={calculo.error}
          entradaInvalida={entrada === null}
          atualizando={calculo.isPlaceholderData}
        >
          {r && <RespostaJuros r={r} selo={seloJuros} visiveis={grafico.visibilidade.visiveis} />}
        </EstadoCalculo>
      }
      cenarios={<Cenarios calculadora="juros-compostos" entrada={entrada} campo={campos.aporte} />}
      numeros={
        <SeusNumeros
          calculadora="juros-compostos"
          campos={camposDaTela(campos)}
          resumoPremissas={`Inflação ${campos.inflacao.texto || "0"}%`}
        />
      }
      onBlur={aoDesfocar}
    >
      {r && <DetalheJuros r={r} taxas={taxas} grafico={grafico} />}
    </CascaCalculadora>
  );
}
