import type { ComponentType, ReactNode, Ref } from "react";
import { skipToken, useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, House, Scale, Sunrise, Target, TrendingUp, type LucideIcon } from "lucide-react";
import type { ConversorTaxas } from "@/hooks/useConversor";
import { useCalculadora } from "@/hooks/useCalculadora";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import { formatCentavos, formatDuracao } from "@/lib/format";
import type {
  AmortizarOuInvestirEntrada,
  AmortizarOuInvestirResultado,
  FinanciamentoEntrada,
  FinanciamentoResultado,
  IdadeDoMilhaoEntrada,
  IdadeDoMilhaoResultado,
  IndependenciaEntrada,
  IndependenciaResultado,
  JurosCompostosEntrada,
  JurosCompostosResultado,
} from "@/types/calculadoras";
import { ABAS, type IdAba } from "./abas";
import { useEntradaAmortizar, useEntradaIndependencia, useEntradaJuros, useEntradaMilhao, useEntradaSacPrice } from "./entradas";
import { Minigrafico, type LinhaMinigrafico } from "./Minigrafico";
import { SeloResposta } from "./Resultado";
import { selo, type Selo } from "./selo";

/** O que a Mesa passa a cada cartão: foco (tabindex móvel) e o que fazer ao abrir. */
interface PropsCartao {
  ref?: Ref<HTMLButtonElement>;
  tabIndex: number;
  aoAbrir: () => void;
}

/** Estado da conta de um cartão: resposta pronta, esperando a conta ou com campo a preencher. */
interface Conta<R> {
  r: R | undefined;
  entradaInvalida: boolean;
  erro: unknown;
}

function respostaOuEspera<R>(conta: Conta<R>, montar: (r: R) => string): string {
  if (conta.entradaInvalida) return "Abra para preencher";
  if (conta.erro) return "Não deu para calcular";
  if (conta.r !== undefined) return montar(conta.r);
  return "Calculando…";
}

function CartaoBase({
  id,
  Icone,
  resposta,
  selo: s,
  linhas,
  ref,
  tabIndex,
  aoAbrir,
}: PropsCartao & {
  id: IdAba;
  Icone: LucideIcon;
  resposta: ReactNode;
  selo: Selo | null;
  linhas: readonly LinhaMinigrafico[];
}) {
  const aba = ABAS.find((a) => a.id === id);
  return (
    <button
      ref={ref}
      type="button"
      tabIndex={tabIndex}
      onClick={aoAbrir}
      data-aba={id}
      className="flex h-full w-full flex-col gap-2 rounded-card border border-border bg-surface p-4 text-left outline-none transition-colors duration-150 hover:border-border-hover hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-cta/60 motion-reduce:transition-none"
    >
      <span className="flex items-center gap-2 text-sm text-fg-muted">
        <Icone aria-hidden className="size-4 shrink-0" />
        {aba?.pergunta}
      </span>
      <span className="font-mono text-2xl font-semibold tabular-nums tracking-tight text-fg">{resposta}</span>
      <span className="min-h-4">{s && <SeloResposta selo={s} />}</span>
      <Minigrafico linhas={linhas} />
    </button>
  );
}

function CartaoJuros(props: PropsCartao) {
  usePrivacidade();
  const { entrada } = useEntradaJuros();
  // Sem CDI nem poupança: a Mesa não vai à rede (as taxas do dia só existem dentro da calculadora).
  const calculo = useCalculadora<JurosCompostosEntrada, JurosCompostosResultado>("calculadora_juros_compostos", entrada);
  const r = entrada !== null && !calculo.error ? calculo.data : undefined;
  const entradaUsada = calculo.entradaDoResultado;
  return (
    <CartaoBase
      {...props}
      id="juros-compostos"
      Icone={TrendingUp}
      resposta={respostaOuEspera({ r, entradaInvalida: entrada === null, erro: calculo.error }, (x) => formatCentavos(x.saldoFinalCentavos))}
      selo={r && entradaUsada ? selo("juros-compostos", entradaUsada, r) : null}
      linhas={
        r
          ? [
              { valores: r.serie.map((p) => p.saldoCentavos), cor: 1 },
              { valores: r.serie.map((p) => p.aportadoCentavos), cor: 2, tracejada: true },
            ]
          : []
      }
    />
  );
}

function CartaoSacPrice(props: PropsCartao) {
  usePrivacidade();
  const { entrada } = useEntradaSacPrice();
  const calculo = useCalculadora<FinanciamentoEntrada, FinanciamentoResultado>("calculadora_financiamento", entrada);
  const r = entrada !== null && !calculo.error ? calculo.data : undefined;
  const entradaUsada = calculo.entradaDoResultado;
  return (
    <CartaoBase
      {...props}
      id="sac-price"
      Icone={House}
      resposta={respostaOuEspera({ r, entradaInvalida: entrada === null, erro: calculo.error }, (x) => formatCentavos(x.economiaJurosCentavos))}
      selo={r && entradaUsada ? selo("sac-price", entradaUsada, r) : null}
      linhas={
        r
          ? [
              { valores: r.serie.map((p) => p.parcelaSacCentavos), cor: 1 },
              { valores: r.serie.map((p) => p.parcelaPriceCentavos), cor: 2, tracejada: true },
            ]
          : []
      }
    />
  );
}

function CartaoAmortizar(props: PropsCartao) {
  usePrivacidade();
  const { entrada } = useEntradaAmortizar();
  const calculo = useCalculadora<AmortizarOuInvestirEntrada, AmortizarOuInvestirResultado>("calculadora_amortizar_ou_investir", entrada);
  const r = entrada !== null && !calculo.error ? calculo.data : undefined;
  const entradaUsada = calculo.entradaDoResultado;
  return (
    <CartaoBase
      {...props}
      id="amortizar-investir"
      Icone={Scale}
      resposta={respostaOuEspera({ r, entradaInvalida: entrada === null, erro: calculo.error }, (x) => formatCentavos(Math.abs(x.diferencaCentavos)))}
      selo={r && entradaUsada ? selo("amortizar-investir", entradaUsada, r) : null}
      linhas={
        r
          ? [
              { valores: r.serie.map((p) => p.economiaAcumuladaCentavos), cor: 1 },
              { valores: r.serie.map((p) => p.ganhoLiquidoCentavos), cor: 2, tracejada: true },
            ]
          : []
      }
    />
  );
}

function CartaoMilhao(props: PropsCartao) {
  usePrivacidade();
  const { entrada } = useEntradaMilhao();
  const calculo = useCalculadora<IdadeDoMilhaoEntrada, IdadeDoMilhaoResultado>("calculadora_idade_do_milhao", entrada);
  const r = entrada !== null && !calculo.error ? calculo.data : undefined;
  const entradaUsada = calculo.entradaDoResultado;
  return (
    <CartaoBase
      {...props}
      id="idade-do-milhao"
      Icone={Target}
      resposta={respostaOuEspera({ r, entradaInvalida: entrada === null, erro: calculo.error }, (x) => {
        if (!x.alcancou) return "—";
        if (x.meses === 0) return "Meta já alcançada";
        return x.idadeFinalMeses != null ? `aos ${formatDuracao(x.idadeFinalMeses)}` : "—";
      })}
      selo={r && entradaUsada ? selo("idade-do-milhao", entradaUsada, r) : null}
      linhas={
        r
          ? [
              { valores: r.serie.map((p) => p.saldoCentavos), cor: 1 },
              { valores: r.serie.map((p) => p.aportadoCentavos), cor: 2, tracejada: true },
            ]
          : []
      }
    />
  );
}

function CartaoIndependencia(props: PropsCartao) {
  usePrivacidade();
  const { entrada, aguardandoGasto } = useEntradaIndependencia();
  const calculo = useCalculadora<IndependenciaEntrada, IndependenciaResultado>("calculadora_independencia", entrada);
  const r = entrada !== null && !calculo.error ? calculo.data : undefined;
  const entradaUsada = calculo.entradaDoResultado;
  return (
    <CartaoBase
      {...props}
      id="independencia-financeira"
      Icone={Sunrise}
      resposta={respostaOuEspera({ r, entradaInvalida: entrada === null && !aguardandoGasto, erro: calculo.error }, (x) => {
        if (!x.alcancou || x.meses == null) return "—";
        return x.meses === 0 ? "Hoje" : `em ${formatDuracao(x.meses)}`;
      })}
      selo={r && entradaUsada ? selo("independencia-financeira", entradaUsada, r) : null}
      linhas={r ? [{ valores: r.serie.map((p) => p.saldoCentavos), cor: 1 }] : []}
    />
  );
}

/** Nanos de real por dólar → centavos, para passar pela máscara de «Mostrar valores» (`formatCentavos`). */
const NANOS_POR_CENTAVO = 10_000_000;

function CartaoConversor(props: PropsCartao) {
  usePrivacidade();
  // Só lê o cache: sem `queryFn` a Mesa nunca pede câmbio. A cotação entra quando o Conversor já foi aberto.
  const { data: taxas } = useQuery<ConversorTaxas>({ queryKey: ["conversor", "taxas"], queryFn: skipToken });
  const dolar = taxas?.taxas.USD;
  return (
    <CartaoBase
      {...props}
      id="conversor"
      Icone={ArrowLeftRight}
      resposta={
        dolar ? (
          `US$ 1 = ${formatCentavos(Math.round(dolar.taxaBrlNanos / NANOS_POR_CENTAVO))}`
        ) : (
          <span className="font-sans text-base font-normal text-fg-muted">Abrir para ver a cotação</span>
        )
      }
      selo={selo("conversor", ["USD"], taxas ?? null)}
      linhas={[]}
    />
  );
}

/** O cartão de cada calculadora, pela chave da aba. */
export const CARTOES: Record<IdAba, ComponentType<PropsCartao>> = {
  "juros-compostos": CartaoJuros,
  "sac-price": CartaoSacPrice,
  "amortizar-investir": CartaoAmortizar,
  "idade-do-milhao": CartaoMilhao,
  "independencia-financeira": CartaoIndependencia,
  conversor: CartaoConversor,
};
