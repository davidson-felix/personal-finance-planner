import { memo, useMemo } from "react";
import { ticksAnuais } from "@/components/charts/eixoTempo";
import { GraficoSimulacao, type ReferenciaGrafico, type SerieGrafico } from "@/components/charts/GraficoSimulacao";
import { useCalculadora } from "@/hooks/useCalculadora";
import { useEstavel } from "@/hooks/useEstavel";
import { formatCentavos, formatCentavosCompacto, formatDuracao } from "@/lib/format";
import type { IdadeDoMilhaoEntrada, IdadeDoMilhaoResultado } from "@/types/calculadoras";
import { BarraComposicao } from "./BarraComposicao";
import { Cenarios } from "./Cenarios";
import { CHAVES_MILHAO, descreverMilhao } from "./descricoesSimulacao";
import type { SimulacaoSalva } from "./historicoSimulacoes";
import { contaMilhao } from "./contaArmada";
import { EntenderConta } from "./EntenderConta";
import { CascaCalculadora } from "./LayoutCalculadora";
import { Recentes } from "./Recentes";
import { EstadoCalculo, Gaveta, ResultadoPrincipal } from "./Resultado";
import type { Selo } from "./selo";
import { type CampoDaTela, SeusNumeros } from "./SeusNumeros";
import { algumTocado, restaurarCampos } from "./useCampo";
import { useEntradaMilhao } from "./entradas";
import { useGravarSimulacao } from "./useHistoricoSimulacoes";
import { useSelo } from "./useSelo";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import { MASCARA_OCULTA } from "@/lib/privacidade";

const SERIES: SerieGrafico[] = [
  { chave: "saldoCentavos", rotulo: "Patrimônio", cor: 1, area: true },
  { chave: "aportadoCentavos", rotulo: "Você aportou", cor: 2, tracejada: true },
];

/** Os campos na ordem original da tela (desempate das Alavancas), com a chave de cada um no contrato. */
function camposDaTela(
  { idade, patrimonio, aporte, taxa, meta, inflacao }: ReturnType<typeof useEntradaMilhao>["campos"],
  dicaPatrimonio: string | undefined,
): CampoDaTela[] {
  return [
    { campo: idade, chave: CHAVES_MILHAO.idade, id: "im-idade", rotulo: "Sua idade hoje", unidade: "anos" },
    {
      campo: patrimonio,
      chave: CHAVES_MILHAO.patrimonio,
      id: "im-patrimonio",
      rotulo: "Patrimônio atual",
      unidade: "R$",
      dica: dicaPatrimonio,
    },
    { campo: aporte, chave: CHAVES_MILHAO.aporte, id: "im-aporte", rotulo: "Aporte mensal", unidade: "R$" },
    { campo: taxa, chave: CHAVES_MILHAO.taxa, id: "im-taxa", rotulo: "Rendimento", unidade: "%", porAno: true },
    { campo: meta, chave: CHAVES_MILHAO.meta, id: "im-meta", rotulo: "Meta", unidade: "R$" },
    { campo: inflacao, chave: CHAVES_MILHAO.inflacao, id: "im-inflacao", rotulo: "Inflação", unidade: "%", porAno: true, premissa: true },
  ];
}

/** N1 e N2: selo + idade em que chega, e a frase com o prazo e o aporte que levam até lá. */
const RespostaMilhao = memo(function RespostaMilhao({
  r,
  aporteCentavos,
  selo,
}: {
  r: IdadeDoMilhaoResultado;
  /** Aporte da entrada que gerou `r`, não o que está sendo digitado. */
  aporteCentavos: number | null;
  selo: Selo | undefined;
}) {
  usePrivacidade();
  if (!r.alcancou || r.meses == null || r.idadeFinalMeses == null) {
    return (
      <ResultadoPrincipal titulo="Meta não alcançada" valor="—" selo={selo}>
        Com esses números a meta não chega em 80 anos. Aumente o aporte ou o rendimento.
      </ResultadoPrincipal>
    );
  }
  if (r.meses === 0) {
    return (
      <ResultadoPrincipal titulo="Meta já alcançada" valor={formatCentavos(r.saldoFinalCentavos)} selo={selo}>
        Seu patrimônio de hoje já passa da meta.
      </ResultadoPrincipal>
    );
  }
  return (
    <ResultadoPrincipal
      titulo="Você chega lá aos"
      valor={formatDuracao(r.idadeFinalMeses)}
      selo={selo}
      destaqueSecundario={{
        rotulo: "Meta corrigida (poder de compra)",
        valor: formatCentavos(r.metaCorrigidaCentavos),
      }}
    >
      <p>
        Faltam {formatDuracao(r.meses)}
        {aporteCentavos !== null && ` guardando ${formatCentavos(aporteCentavos)} por mês`}. Em dinheiro de hoje, a meta
        vale {formatCentavos(r.metaEmValorDeHojeCentavos)}.
      </p>
    </ResultadoPrincipal>
  );
});

/** N3 (Opção 3): barra proporcional → gráfico por idade imediato → memória de cálculo e marcos no rodapé. */
const DetalheMilhao = memo(function DetalheMilhao({
  r,
  entrada,
}: {
  r: IdadeDoMilhaoResultado;
  /** Entrada que gerou `r`, não a que está sendo digitada. */
  entrada: IdadeDoMilhaoEntrada | null;
}) {
  const oculto = usePrivacidade();
  const idadeInicial = r.serie[0]?.idadeMeses ?? 0;
  const formatarEixo = useMemo(() => (mes: number) => `${Math.floor((idadeInicial + mes) / 12)}`, [idadeInicial]);
  const formatarIdade = useMemo(() => (mes: number) => `aos ${formatDuracao(idadeInicial + mes)}`, [idadeInicial]);
  const ultimoMes = r.serie[r.serie.length - 1]?.mes ?? 0;
  const ticks = useMemo(() => ticksAnuais(ultimoMes, idadeInicial), [ultimoMes, idadeInicial]);
  const marcos = r.marcos;
  const referencias = useMemo<ReferenciaGrafico[]>(
    () =>
      marcos.map((m) => ({
        eixo: "y",
        valor: m.valorCentavos,
        rotulo: oculto ? MASCARA_OCULTA : formatCentavosCompacto(m.valorCentavos),
      })),
    [marcos, oculto],
  );
  const jurosAcumulados = Math.max(0, r.saldoFinalCentavos - r.totalAportadoCentavos);

  return (
    <>
      <BarraComposicao
        titulo="Composição do patrimônio"
        segmentos={[
          { rotulo: "Você aporta", valorCentavos: r.totalAportadoCentavos, cor: "serie-2" },
          { rotulo: "Juros compostos", valorCentavos: jurosAcumulados, cor: "serie-1" },
        ]}
      />
      <GraficoSimulacao
        titulo="Patrimônio por idade"
        dados={r.serie}
        chaveX="mes"
        formatarEixoX={formatarEixo}
        ticksX={ticks}
        formatarX={formatarIdade}
        series={SERIES}
        referencias={referencias}
        idPersistencia="idade-do-milhao"
      />
      <EntenderConta contas={contaMilhao(r, entrada)} />
      {r.marcos.length > 0 && (
        <Gaveta titulo={`Marcos no caminho (${r.marcos.length})`}>
          <ul className="flex flex-col">
            {r.marcos.map((m) => (
              <li
                key={m.valorCentavos}
                className="flex justify-between border-b border-border py-1.5 font-mono text-sm tabular-nums"
              >
                <span className="text-fg">{formatCentavos(m.valorCentavos)}</span>
                <span className="text-fg-muted">aos {formatDuracao(m.idadeMeses)}</span>
              </li>
            ))}
          </ul>
        </Gaveta>
      )}
    </>
  );
});

export function IdadeDoMilhao() {
  const { campos, entrada, patrimonioReal } = useEntradaMilhao();
  const calculo = useCalculadora<IdadeDoMilhaoEntrada, IdadeDoMilhaoResultado>("calculadora_idade_do_milhao", entrada);
  const r = calculo.data;
  const seloMilhao = useSelo("idade-do-milhao", calculo.entradaDoResultado, r);
  const { aoDesfocar, falhouGravar } = useGravarSimulacao({
    calculadora: "idade_do_milhao",
    entrada,
    calculo,
    tocada: algumTocado(campos),
    resultado: (res: IdadeDoMilhaoResultado) => ({
      centavos: res.saldoFinalCentavos,
      meses: res.alcancou ? (res.meses === 0 ? 0 : res.idadeFinalMeses) : null,
    }),
  });
  const restaurar = useEstavel((s: SimulacaoSalva) => restaurarCampos(campos, CHAVES_MILHAO, s.entrada));

  return (
    <CascaCalculadora
      recentes={
        <Recentes calculadora="idade_do_milhao" descrever={descreverMilhao} aoRestaurar={restaurar} falhouGravar={falhouGravar} />
      }
      resposta={
        <EstadoCalculo
          temResultado={r !== undefined}
          erro={calculo.error}
          entradaInvalida={entrada === null}
          atualizando={calculo.isPlaceholderData}
        >
          {r && (
            <RespostaMilhao
              r={r}
              aporteCentavos={calculo.entradaDoResultado?.aporteMensalCentavos ?? null}
              selo={seloMilhao}
            />
          )}
        </EstadoCalculo>
      }
      cenarios={<Cenarios calculadora="idade-do-milhao" entrada={entrada} campo={campos.aporte} />}
      numeros={
        <SeusNumeros
          calculadora="idade-do-milhao"
          campos={camposDaTela(campos, patrimonioReal.dica)}
          resumoPremissas={`Inflação ${campos.inflacao.texto || "0"}%`}
        />
      }
      onBlur={aoDesfocar}
    >
      {r && <DetalheMilhao r={r} entrada={calculo.entradaDoResultado} />}
    </CascaCalculadora>
  );
}
