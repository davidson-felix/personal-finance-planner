import { memo, useMemo } from "react";
import { ticksDoEixoMeses } from "@/components/charts/eixoTempo";
import { GraficoSimulacao, type ReferenciaGrafico, type SerieGrafico } from "@/components/charts/GraficoSimulacao";
import { useCalculadora } from "@/hooks/useCalculadora";
import { useEstavel } from "@/hooks/useEstavel";
import { mesDaVirada, rotuloMes } from "@/lib/calculadoras";
import { formatCentavos, formatDuracao, formatarEixoMeses } from "@/lib/format";
import type {
  AmortizarOuInvestirEntrada,
  AmortizarOuInvestirResultado,
  ModoAmortizacao,
  PontoAmortizarOuInvestir,
} from "@/types/calculadoras";
import { BarraComposicao } from "./BarraComposicao";
import { Cenarios } from "./Cenarios";
import { CHAVES_AMORTIZAR, descreverAmortizar } from "./descricoesSimulacao";
import type { SimulacaoSalva } from "./historicoSimulacoes";
import { contaAmortizar } from "./contaArmada";
import { EntenderConta } from "./EntenderConta";
import { CascaCalculadora } from "./LayoutCalculadora";
import { Recentes } from "./Recentes";
import { Dado, EstadoCalculo, Gaveta, LadoComparacao, ResultadoPrincipal } from "./Resultado";
import { Segmentado } from "./Segmentado";
import type { Selo } from "./selo";
import { type CampoDaTela, SeusNumeros } from "./SeusNumeros";
import { algumTocado, restaurarCampos } from "./useCampo";
import { useEntradaAmortizar } from "./entradas";
import { useGravarSimulacao } from "./useHistoricoSimulacoes";
import { useSelo } from "./useSelo";
import { usePrivacidade } from "@/hooks/usePrivacidade";

const MODOS = [
  { valor: "prazo", rotulo: "Reduzir o prazo" },
  { valor: "parcela", rotulo: "Reduzir a parcela" },
] as const;

const ehModo = (valor: unknown): valor is ModoAmortizacao => valor === "prazo" || valor === "parcela";

/** Vantagem com sinal para o histórico: positiva = amortizar vence, negativa = investir. */
function vantagemComSinal(r: AmortizarOuInvestirResultado): number {
  return r.vencedor === "investir" ? -r.diferencaCentavos : r.diferencaCentavos;
}

const economia = (p: PontoAmortizarOuInvestir) => p.economiaAcumuladaCentavos;
const ganho = (p: PontoAmortizarOuInvestir) => p.ganhoLiquidoCentavos;

function detalheAmortizar(r: AmortizarOuInvestirResultado, modo: ModoAmortizacao): string {
  if (r.novaParcelaCentavos === 0) return "de juros economizados — a dívida acaba hoje";
  if (modo === "prazo") {
    return r.mesesEconomizados > 0
      ? `de juros economizados · ${formatDuracao(r.mesesEconomizados)} a menos de dívida`
      : "de juros economizados · sem redução no prazo";
  }
  return r.novaParcelaCentavos < r.parcelaAtualCentavos
    ? "de juros economizados · mesmo prazo, parcela menor"
    : "de juros economizados · mesmo prazo, sem redução na parcela";
}

/**
 * Os campos na ordem original da tela (desempate das Alavancas). Rendimento e
 * IR só afinam o lado do investimento: vão para «Mais premissas».
 */
function camposDaTela({
  saldo,
  taxaDivida,
  prazo,
  extra,
  rendimento,
  ir,
}: ReturnType<typeof useEntradaAmortizar>["campos"]): CampoDaTela[] {
  return [
    { campo: saldo, chave: CHAVES_AMORTIZAR.saldo, id: "av-saldo", rotulo: "Saldo devedor", unidade: "R$" },
    {
      campo: taxaDivida,
      chave: CHAVES_AMORTIZAR.taxaDivida,
      id: "av-taxa-divida",
      rotulo: "Juros da dívida",
      unidade: "%",
      porAno: true,
    },
    { campo: prazo, chave: CHAVES_AMORTIZAR.prazo, id: "av-prazo", rotulo: "Prazo restante", unidade: "anos" },
    { campo: extra, chave: CHAVES_AMORTIZAR.extra, id: "av-extra", rotulo: "Dinheiro disponível", unidade: "R$" },
    {
      campo: rendimento,
      chave: CHAVES_AMORTIZAR.rendimento,
      id: "av-rendimento",
      rotulo: "Rendimento bruto",
      unidade: "%",
      porAno: true,
      dica: "do investimento, antes do IR",
      premissa: true,
    },
    {
      campo: ir,
      chave: CHAVES_AMORTIZAR.ir,
      id: "av-ir",
      rotulo: "IR sobre o rendimento",
      unidade: "%",
      dica: "22,5% até 6 meses; 15% acima de 2 anos",
      premissa: true,
    },
  ];
}

/** N1 e N2: selo + a vantagem de quem vence, e até quando o outro estava na frente. */
const RespostaAmortizar = memo(function RespostaAmortizar({
  r,
  selo,
}: {
  r: AmortizarOuInvestirResultado;
  selo: Selo | undefined;
}) {
  usePrivacidade();
  const virada = useMemo(() => mesDaVirada(r.serie, economia, ganho), [r]);
  const nomeVencedor = r.vencedor === "amortizar" ? "amortizar" : "investir";
  const nomePerdedor = r.vencedor === "amortizar" ? "investir" : "amortizar";

  return (
    <ResultadoPrincipal
      titulo={r.vencedor === "empate" ? "Empate" : `Vale mais ${nomeVencedor}`}
      valor={formatCentavos(r.diferencaCentavos)}
      selo={selo}
      destaqueSecundario={
        r.mesesEconomizados > 0
          ? { rotulo: "Prazo economizado", valor: formatDuracao(r.mesesEconomizados), tom: "positivo" }
          : { rotulo: "Nova parcela", valor: formatCentavos(r.novaParcelaCentavos) }
      }
    >
      {r.vencedor === "empate"
        ? "As duas escolhas rendem o mesmo neste cenário."
        : `de diferença a favor de ${nomeVencedor}${
            virada != null ? ` — até ${formatDuracao(virada)}, ${nomePerdedor} estava na frente` : ""
          }.`}
    </ResultadoPrincipal>
  );
});

/** N3 (Opção 3): barra proporcional → resumo dos dois lados → gráfico imediato → memória de cálculo recolhida. */
const DetalheAmortizar = memo(function DetalheAmortizar({
  r,
  entrada,
  modo,
}: {
  r: AmortizarOuInvestirResultado;
  /** Entrada que gerou `r`, não a que está sendo digitada. */
  entrada: AmortizarOuInvestirEntrada | null;
  modo: ModoAmortizacao;
}) {
  usePrivacidade();
  const vencedor = r.vencedor;
  const series = useMemo<SerieGrafico[]>(
    () => [
      { chave: "economiaAcumuladaCentavos", rotulo: "Amortizar", cor: 1, vencedora: vencedor === "amortizar" },
      { chave: "ganhoLiquidoCentavos", rotulo: "Investir", cor: 2, vencedora: vencedor === "investir" },
    ],
    [vencedor],
  );
  const virada = useMemo(() => mesDaVirada(r.serie, economia, ganho), [r]);
  const referencias = useMemo<ReferenciaGrafico[]>(
    () => (virada != null ? [{ eixo: "x", valor: virada, rotulo: "virada" }] : []),
    [virada],
  );
  const ultimoMes = r.serie[r.serie.length - 1]?.mes ?? 0;
  const formatarEixo = useMemo(() => formatarEixoMeses(ultimoMes), [ultimoMes]);
  const ticks = useMemo(() => ticksDoEixoMeses(ultimoMes), [ultimoMes]);

  return (
    <>
      <BarraComposicao
        titulo="Amortizar × Investir"
        segmentos={[
          { rotulo: "Amortizar", valorCentavos: r.economiaJurosCentavos, cor: "serie-1" },
          { rotulo: "Investir líquido", valorCentavos: r.ganhoInvestindoCentavos, cor: "serie-2" },
        ]}
      />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <LadoComparacao
          titulo="Amortizar"
          valor={formatCentavos(r.economiaJurosCentavos)}
          legenda={detalheAmortizar(r, modo)}
          vencedor={r.vencedor === "amortizar"}
        >
          <Dado rotulo="Parcela hoje" valor={formatCentavos(r.parcelaAtualCentavos)} />
          <Dado rotulo="Parcela depois" valor={formatCentavos(r.novaParcelaCentavos)} />
        </LadoComparacao>
        <LadoComparacao
          titulo="Investir"
          valor={formatCentavos(r.ganhoInvestindoCentavos)}
          legenda="de ganho líquido, já descontado o IR"
          vencedor={r.vencedor === "investir"}
        >
          <Dado rotulo="Rende bruto" valor={formatCentavos(r.investimento.brutoCentavos)} />
          <Dado rotulo="IR" valor={formatCentavos(r.investimento.irCentavos)} />
        </LadoComparacao>
      </div>

      <GraficoSimulacao
        titulo="Quanto cada escolha rende até o mês"
        dados={r.serie}
        chaveX="mes"
        formatarEixoX={formatarEixo}
        ticksX={ticks}
        formatarX={rotuloMes}
        series={series}
        referencias={referencias}
        idPersistencia="amortizar-investir"
      />

      <EntenderConta contas={contaAmortizar(r, entrada)} />

      <Gaveta titulo="Por que a comparação usa o rendimento líquido">
        <p>
          Abater dívida é ganho garantido e livre de imposto; o investimento paga IR e tem risco — por isso a
          comparação usa o rendimento líquido. Com dívida cara, dificilmente um investimento seguro vence.
        </p>
      </Gaveta>
    </>
  );
});

export function AmortizarOuInvestir() {
  const { campos, modo: escolha, entrada } = useEntradaAmortizar();
  // `escolhido` nulo = o padrão ("prazo") que ninguém escolheu: não conta como mexer.
  const modo = escolha.valor;
  const setModo = escolha.definir;

  const calculo = useCalculadora<AmortizarOuInvestirEntrada, AmortizarOuInvestirResultado>(
    "calculadora_amortizar_ou_investir",
    entrada,
  );
  const r = calculo.data;
  const seloAmortizar = useSelo("amortizar-investir", calculo.entradaDoResultado, r);
  const { aoDesfocar, falhouGravar } = useGravarSimulacao({
    calculadora: "amortizar_investir",
    entrada,
    calculo,
    tocada: algumTocado(campos) || escolha.escolhido !== null,
    resultado: (res: AmortizarOuInvestirResultado) => ({ centavos: vantagemComSinal(res), meses: null }),
  });
  const restaurar = useEstavel((s: SimulacaoSalva) => {
    const modoSalvo = s.entrada.modo;
    if (!ehModo(modoSalvo) || !restaurarCampos(campos, CHAVES_AMORTIZAR, s.entrada)) return false;
    setModo(modoSalvo);
    return true;
  });

  return (
    <CascaCalculadora
      recentes={
        <Recentes calculadora="amortizar_investir" descrever={descreverAmortizar} aoRestaurar={restaurar} falhouGravar={falhouGravar} />
      }
      resposta={
        <EstadoCalculo
          temResultado={r !== undefined}
          erro={calculo.error}
          entradaInvalida={entrada === null}
          atualizando={calculo.isPlaceholderData}
        >
          {r && <RespostaAmortizar r={r} selo={seloAmortizar} />}
        </EstadoCalculo>
      }
      cenarios={<Cenarios calculadora="amortizar-investir" entrada={entrada} campo={campos.extra} />}
      numeros={
        <SeusNumeros
          calculadora="amortizar-investir"
          campos={camposDaTela(campos)}
          resumoPremissas={`IR ${campos.ir.texto || "0"}% · ${modo === "prazo" ? "Prazo" : "Parcela"}`}
          maisPremissas={<Segmentado rotulo="Ao amortizar" opcoes={MODOS} valor={modo} onChange={setModo} />}
        />
      }
      onBlur={aoDesfocar}
    >
      {r && <DetalheAmortizar r={r} entrada={calculo.entradaDoResultado} modo={calculo.entradaDoResultado?.modo ?? modo} />}
    </CascaCalculadora>
  );
}
