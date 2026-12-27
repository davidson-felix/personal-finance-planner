import { memo, useMemo, useState } from "react";
import { ticksDoEixoMeses } from "@/components/charts/eixoTempo";
import { GraficoSimulacao, type SerieGrafico } from "@/components/charts/GraficoSimulacao";
import { useCalculadora } from "@/hooks/useCalculadora";
import { useEstavel } from "@/hooks/useEstavel";
import { rotuloMes } from "@/lib/calculadoras";
import { formatCentavos, formatPercentualBp, formatarEixoMeses } from "@/lib/format";
import type { FinanciamentoEntrada, FinanciamentoResultado } from "@/types/calculadoras";
import { BarraComposicao } from "./BarraComposicao";
import { Cenarios } from "./Cenarios";
import { CHAVES_SAC_PRICE, descreverSacPrice } from "./descricoesSimulacao";
import type { SimulacaoSalva } from "./historicoSimulacoes";
import { contaSacPrice } from "./contaArmada";
import { EntenderConta } from "./EntenderConta";
import { CascaCalculadora } from "./LayoutCalculadora";
import { Recentes } from "./Recentes";
import { Dado, EstadoCalculo, LadoComparacao, ResultadoPrincipal } from "./Resultado";
import { Segmentado } from "./Segmentado";
import type { Selo } from "./selo";
import { type CampoDaTela, SeusNumeros } from "./SeusNumeros";
import { algumTocado, restaurarCampos } from "./useCampo";
import { useEntradaSacPrice } from "./entradas";
import { useGravarSimulacao } from "./useHistoricoSimulacoes";
import { useSelo } from "./useSelo";
import { usePrivacidade } from "@/hooks/usePrivacidade";

type Visao = "parcela" | "saldo" | "juros";

const VISOES = [
  { valor: "parcela", rotulo: "Parcela" },
  { valor: "saldo", rotulo: "Saldo devedor" },
  { valor: "juros", rotulo: "Juros pagos" },
] as const;

const CHAVES: Record<Visao, { sac: string; price: string; titulo: string }> = {
  parcela: { sac: "parcelaSacCentavos", price: "parcelaPriceCentavos", titulo: "Parcela mês a mês" },
  saldo: { sac: "saldoSacCentavos", price: "saldoPriceCentavos", titulo: "Quanto ainda falta pagar" },
  juros: { sac: "jurosAcumuladosSacCentavos", price: "jurosAcumuladosPriceCentavos", titulo: "Juros pagos até o mês" },
};

/** Os campos na ordem original da tela (desempate das Alavancas), com a chave de cada um no contrato. */
function camposDaTela({ principal, taxa, prazo }: ReturnType<typeof useEntradaSacPrice>["campos"]): CampoDaTela[] {
  return [
    { campo: principal, chave: CHAVES_SAC_PRICE.principal, id: "sp-principal", rotulo: "Valor financiado", unidade: "R$" },
    { campo: taxa, chave: CHAVES_SAC_PRICE.taxa, id: "sp-taxa", rotulo: "Juros", unidade: "%", porAno: true },
    { campo: prazo, chave: CHAVES_SAC_PRICE.prazo, id: "sp-anos", rotulo: "Prazo", unidade: "anos", dica: "até 100 anos" },
  ];
}

/** N1 e N2: selo + quanto a escolha economiza, e o preço dessa escolha no começo. */
const RespostaSacPrice = memo(function RespostaSacPrice({ r, selo }: { r: FinanciamentoResultado; selo: Selo | undefined }) {
  usePrivacidade();
  if (r.maisVantajoso === "empate") {
    return (
      <ResultadoPrincipal titulo="Os dois custam o mesmo" valor={formatCentavos(r.sac.totalPagoCentavos)} selo={selo}>
        {r.sac.totalJurosCentavos === 0 ? (
          "Sem juros, SAC e Price pagam exatamente o valor financiado."
        ) : (
          <>
            Neste cenário, SAC e Price somam exatamente os mesmos{" "}
            <span className="font-mono tabular-nums text-fg">{formatCentavos(r.sac.totalJurosCentavos)}</span> de juros.
          </>
        )}
      </ResultadoPrincipal>
    );
  }
  return (
    <ResultadoPrincipal
      titulo={`Escolhendo ${r.maisVantajoso === "sac" ? "SAC" : "Price"} você economiza`}
      valor={formatCentavos(r.economiaJurosCentavos)}
      selo={selo}
      destaqueSecundario={{
        rotulo: "1ª parcela SAC",
        valor: formatCentavos(r.sac.primeiraParcelaCentavos),
      }}
    >
      Em troca, a 1ª parcela do SAC é{" "}
      <span className="font-mono tabular-nums text-fg">{formatCentavos(r.diferencaPrimeiraParcelaCentavos)}</span> mais
      alta. A pergunta certa é se o seu orçamento aguenta o começo mais pesado.
    </ResultadoPrincipal>
  );
});

/** N3 (Opção 3): barra proporcional → resumo SAC × Price → gráfico imediato → memória de cálculo recolhida. */
const DetalheSacPrice = memo(function DetalheSacPrice({
  r,
  entrada,
  visao,
  setVisao,
}: {
  r: FinanciamentoResultado;
  /** Entrada que gerou `r`, não a que está sendo digitada. */
  entrada: FinanciamentoEntrada | null;
  visao: Visao;
  setVisao: (v: Visao) => void;
}) {
  usePrivacidade();
  const maisVantajoso = r.maisVantajoso;
  const series = useMemo<SerieGrafico[]>(
    () => [
      { id: "sac", chave: CHAVES[visao].sac, rotulo: "SAC", cor: 1, vencedora: maisVantajoso === "sac" },
      { id: "price", chave: CHAVES[visao].price, rotulo: "Price", cor: 2, vencedora: maisVantajoso === "price" },
    ],
    [visao, maisVantajoso],
  );
  const ultimoMes = r.serie[r.serie.length - 1]?.mes ?? 0;
  const formatarEixo = useMemo(() => formatarEixoMeses(ultimoMes), [ultimoMes]);
  const ticks = useMemo(() => ticksDoEixoMeses(ultimoMes), [ultimoMes]);
  const principal = entrada?.principalCentavos ?? Math.max(0, r.sac.totalPagoCentavos - r.sac.totalJurosCentavos);
  const jurosVencedor = r.maisVantajoso === "price" ? r.price.totalJurosCentavos : r.sac.totalJurosCentavos;
  const rotuloJuros =
    r.maisVantajoso === "price" ? "Juros (Price)" : r.maisVantajoso === "empate" ? "Juros" : "Juros (SAC)";

  return (
    <>
      <BarraComposicao
        titulo="Composição do total pago"
        segmentos={[
          { rotulo: "Valor financiado", valorCentavos: principal, cor: "serie-2" },
          { rotulo: rotuloJuros, valorCentavos: jurosVencedor, cor: "serie-1" },
        ]}
      />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <LadoComparacao
          titulo="SAC — parcela que cai"
          valor={formatCentavos(r.sac.totalJurosCentavos)}
          legenda="de juros no total"
          vencedor={r.maisVantajoso === "sac"}
        >
          <Dado rotulo="1ª parcela" valor={formatCentavos(r.sac.primeiraParcelaCentavos)} />
          <Dado rotulo="Última parcela" valor={formatCentavos(r.sac.ultimaParcelaCentavos)} />
          <Dado rotulo="Total pago" valor={formatCentavos(r.sac.totalPagoCentavos)} />
          <Dado rotulo="Juros sobre o financiado" valor={formatPercentualBp(r.sac.custoEfetivoBp)} />
        </LadoComparacao>
        <LadoComparacao
          titulo="Price — parcela fixa"
          valor={formatCentavos(r.price.totalJurosCentavos)}
          legenda="de juros no total"
          vencedor={r.maisVantajoso === "price"}
        >
          <Dado rotulo="Parcela" valor={formatCentavos(r.price.primeiraParcelaCentavos)} />
          <Dado rotulo="Última parcela" valor={formatCentavos(r.price.ultimaParcelaCentavos)} />
          <Dado rotulo="Total pago" valor={formatCentavos(r.price.totalPagoCentavos)} />
          <Dado rotulo="Juros sobre o financiado" valor={formatPercentualBp(r.price.custoEfetivoBp)} />
        </LadoComparacao>
      </div>
      <div className="flex justify-end">
        <Segmentado rotulo="O que o gráfico mostra" opcoes={VISOES} valor={visao} onChange={setVisao} />
      </div>
      <GraficoSimulacao
        titulo={CHAVES[visao].titulo}
        dados={r.serie}
        chaveX="mes"
        formatarEixoX={formatarEixo}
        ticksX={ticks}
        formatarX={rotuloMes}
        series={series}
        idPersistencia="sac-price"
      />
      <EntenderConta contas={contaSacPrice(r, entrada)} />
    </>
  );
});

export function FinanciamentoSacPrice() {
  const { campos, entrada } = useEntradaSacPrice();
  const [visao, setVisao] = useState<Visao>("parcela");

  const calculo = useCalculadora<FinanciamentoEntrada, FinanciamentoResultado>("calculadora_financiamento", entrada);
  const r = calculo.data;
  const seloSacPrice = useSelo("sac-price", calculo.entradaDoResultado, r);
  const { aoDesfocar, falhouGravar } = useGravarSimulacao({
    calculadora: "sac_price",
    entrada,
    calculo,
    tocada: algumTocado(campos),
    resultado: (res: FinanciamentoResultado) => ({ centavos: res.economiaJurosCentavos, meses: null }),
  });
  const restaurar = useEstavel((s: SimulacaoSalva) => restaurarCampos(campos, CHAVES_SAC_PRICE, s.entrada));

  return (
    <CascaCalculadora
      recentes={
        <Recentes calculadora="sac_price" descrever={descreverSacPrice} aoRestaurar={restaurar} falhouGravar={falhouGravar} />
      }
      resposta={
        <EstadoCalculo
          temResultado={r !== undefined}
          erro={calculo.error}
          entradaInvalida={entrada === null}
          atualizando={calculo.isPlaceholderData}
        >
          {r && <RespostaSacPrice r={r} selo={seloSacPrice} />}
        </EstadoCalculo>
      }
      cenarios={<Cenarios calculadora="sac-price" entrada={entrada} campo={campos.prazo} />}
      numeros={<SeusNumeros calculadora="sac-price" campos={camposDaTela(campos)} />}
      onBlur={aoDesfocar}
    >
      {r && <DetalheSacPrice r={r} entrada={calculo.entradaDoResultado} visao={visao} setVisao={setVisao} />}
    </CascaCalculadora>
  );
}
