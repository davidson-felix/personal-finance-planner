import { formatCentavosInput } from "@/lib/format";
import type {
  AmortizarOuInvestirEntrada,
  FinanciamentoEntrada,
  IdadeDoMilhaoEntrada,
  IndependenciaEntrada,
  JurosCompostosEntrada,
  ModoAmortizacao,
} from "@/types/calculadoras";
import { guardarEm, lerCampos, useCampo, useEscolha } from "./useCampo";
import {
  DICA_GASTO_AUSENTE,
  dicaGastoMedio,
  patrimonioPreenchido,
  useGastoMedio12Meses,
  usePatrimonioAtualCentavos,
  type GastoMedio12Meses,
} from "./useDadosReais";

/*
 * Os campos de cada calculadora (padrão, tipo e onde moram na loja) e a
 * entrada do Rust montada deles. A calculadora aberta e o cartão da Mesa
 * chamam o mesmo gancho: leem o mesmo texto da loja, então a resposta do
 * cartão é sempre a da calculadora, mesmo nunca aberta.
 */

const ondeJuros = guardarEm("juros-compostos");
const ondeSac = guardarEm("sac-price");
const ondeAmortizar = guardarEm("amortizar-investir");
const ondeMilhao = guardarEm("idade-do-milhao");
const ondeIndependencia = guardarEm("independencia-financeira");

export function useEntradaJuros() {
  const campos = {
    inicial: useCampo("reais", "0", ondeJuros("inicial")),
    aporte: useCampo("reais", "500", ondeJuros("aporte")),
    taxa: useCampo("percentual", "10", ondeJuros("taxa")),
    prazo: useCampo("anos", "20", ondeJuros("prazo")),
    inflacao: useCampo("percentual", "4,5", ondeJuros("inflacao")),
  };
  const v = lerCampos(campos);
  const entrada: JurosCompostosEntrada | null = v && {
    inicialCentavos: v.inicial,
    aporteCentavos: v.aporte,
    taxaAnualBp: v.taxa,
    meses: v.prazo,
    inflacaoAnualBp: v.inflacao,
  };
  return { campos, entrada };
}

export function useEntradaSacPrice() {
  const campos = {
    principal: useCampo("reais", "300.000", ondeSac("principal")),
    taxa: useCampo("percentual", "11", ondeSac("taxa")),
    prazo: useCampo("anos", "30", ondeSac("prazo")),
  };
  const v = lerCampos(campos);
  const entrada: FinanciamentoEntrada | null = v && { principalCentavos: v.principal, taxaAnualBp: v.taxa, meses: v.prazo };
  return { campos, entrada };
}

const MODOS_AMORTIZACAO: readonly ModoAmortizacao[] = ["prazo", "parcela"];

export function useEntradaAmortizar() {
  const campos = {
    saldo: useCampo("reais", "100.000", ondeAmortizar("saldo")),
    taxaDivida: useCampo("percentual", "12", ondeAmortizar("taxaDivida")),
    prazo: useCampo("anos", "10", ondeAmortizar("prazo")),
    extra: useCampo("reais", "20.000", ondeAmortizar("extra")),
    rendimento: useCampo("percentual", "10", ondeAmortizar("rendimento")),
    ir: useCampo("percentual", "15", ondeAmortizar("ir")),
  };
  const modo = useEscolha(MODOS_AMORTIZACAO, "prazo", ondeAmortizar("modo"));
  const v = lerCampos(campos);
  const entrada: AmortizarOuInvestirEntrada | null = v && {
    saldoDevedorCentavos: v.saldo,
    taxaDividaAnualBp: v.taxaDivida,
    meses: v.prazo,
    valorExtraCentavos: v.extra,
    rendimentoAnualBp: v.rendimento,
    aliquotaIrBp: v.ir,
    modo: modo.valor,
  };
  return { campos, modo, entrada };
}

export function useEntradaMilhao() {
  const patrimonioReal = patrimonioPreenchido(usePatrimonioAtualCentavos());
  const campos = {
    idade: useCampo("inteiro", "30", ondeMilhao("idade")),
    // Negativo ou ainda sem dado: começa em 0 e a dica diz por quê (`patrimonioPreenchido`).
    patrimonio: useCampo("reais", patrimonioReal.padrao, ondeMilhao("patrimonio")),
    aporte: useCampo("reais", "1.000", ondeMilhao("aporte")),
    taxa: useCampo("percentual", "10", ondeMilhao("taxa")),
    meta: useCampo("reais", "1.000.000", ondeMilhao("meta")),
    inflacao: useCampo("percentual", "4,5", ondeMilhao("inflacao")),
  };
  const v = lerCampos(campos);
  const entrada: IdadeDoMilhaoEntrada | null = v && {
    idadeAtualAnos: v.idade,
    patrimonioAtualCentavos: v.patrimonio,
    aporteMensalCentavos: v.aporte,
    taxaAnualBp: v.taxa,
    metaCentavos: v.meta,
    inflacaoAnualBp: v.inflacao,
  };
  return { campos, entrada, patrimonioReal };
}

/** Sem gasto real (nenhuma conta nos últimos 12 meses) o campo começa num exemplo. */
const GASTO_EXEMPLO = "5.000";

/** Enquanto a varredura não chega, campo vazio e aviso — nunca o exemplo nem um 0 fabricado. */
function gastoPreenchido({ carregando, media }: GastoMedio12Meses): { padrao: string; dica?: string } {
  if (carregando) return { padrao: "", dica: DICA_GASTO_AUSENTE };
  if (media == null) return { padrao: GASTO_EXEMPLO };
  return { padrao: formatCentavosInput(media.centavos), dica: dicaGastoMedio(media.meses) };
}

export function useEntradaIndependencia() {
  const patrimonioReal = patrimonioPreenchido(usePatrimonioAtualCentavos());
  const gastoReal = gastoPreenchido(useGastoMedio12Meses());
  const campos = {
    gasto: useCampo("reais", gastoReal.padrao, ondeIndependencia("gasto")),
    // Negativo ou ainda sem dado: começa em 0 e a dica diz por quê (`patrimonioPreenchido`).
    patrimonio: useCampo("reais", patrimonioReal.padrao, ondeIndependencia("patrimonio")),
    aporte: useCampo("reais", "1.000", ondeIndependencia("aporte")),
    taxa: useCampo("percentual", "7", ondeIndependencia("taxa")),
    retirada: useCampo("percentual", "4", ondeIndependencia("retirada")),
  };
  const v = lerCampos(campos);
  const entrada: IndependenciaEntrada | null = v && {
    gastoMensalCentavos: v.gasto,
    patrimonioAtualCentavos: v.patrimonio,
    aporteMensalCentavos: v.aporte,
    taxaAnualBp: v.taxa,
    taxaRetiradaBp: v.retirada,
  };
  const aguardandoGasto =
    gastoReal.dica === DICA_GASTO_AUSENTE &&
    !campos.gasto.tocado &&
    !campos.gasto.invalido &&
    campos.gasto.valor === null &&
    campos.patrimonio.valor != null &&
    campos.aporte.valor != null &&
    campos.taxa.valor != null &&
    campos.retirada.valor != null;
  return { campos, entrada, patrimonioReal, gastoReal, aguardandoGasto };
}
