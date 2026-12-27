import type { FaixaPagamento, RegraEncargo } from "@/types/domain";

export interface ProximaMudancaFaixa {
  data: string;
  valorCentavos: number;
  regra?: RegraEncargo;
}

export interface ValorDevidoResultado {
  valorCentavos: number;
  faixaAtual: FaixaPagamento;
  proximaMudanca: ProximaMudancaFaixa | null;
  economiaSePagarHoje: number;
}

function normalizarHojeIso(hoje?: string | Date): string {
  if (!hoje) {
    const d = new Date();
    const ano = d.getFullYear();
    const mes = String(d.getMonth() + 1).padStart(2, "0");
    const dia = String(d.getDate()).padStart(2, "0");
    return `${ano}-${mes}-${dia}`;
  }
  if (hoje instanceof Date) {
    const ano = hoje.getFullYear();
    const mes = String(hoje.getMonth() + 1).padStart(2, "0");
    const dia = String(hoje.getDate()).padStart(2, "0");
    return `${ano}-${mes}-${dia}`;
  }
  return hoje.slice(0, 10);
}

/**
 * Ordena faixas por data `ate` crescente, deixando `ate: null` por último.
 * Se duas faixas tiverem a mesma data ou ambas forem null, mantém a ordem original
 * (que normalmente é desconto -> normal -> encargo).
 */
export function ordenarFaixas(faixas: FaixaPagamento[]): FaixaPagamento[] {
  return [...faixas].sort((a, b) => {
    if (a.ate == null && b.ate == null) return 0;
    if (a.ate == null) return 1;
    if (b.ate == null) return -1;
    return a.ate.localeCompare(b.ate);
  });
}

/**
 * Função pura que determina a faixa vigente de pagamento para uma conta na data `hoje`,
 * o valor devido atual em centavos, a próxima mudança prevista (se houver) e a economia
 * obtida se pagar hoje em vez de perder o prazo.
 *
 * Regras:
 * - Lista nula ou vazia devolve `null` (nunca 0 nem inventa valor).
 * - Faixa com `ate: null` não tem data limite (vigente até o fim).
 * - Pagar até a data `ate` (inclusive) custa `valorCentavos`.
 * - Na virada do dia (hoje > ate), a faixa expira e a próxima passa a vigorar.
 */
export function valorDevido(
  faixas: FaixaPagamento[] | null | undefined,
  hoje?: string | Date,
): ValorDevidoResultado | null {
  if (!faixas || faixas.length === 0) {
    return null;
  }

  const lista = ordenarFaixas(faixas);
  const hojeIso = normalizarHojeIso(hoje);

  let idxAtual = -1;
  for (let i = 0; i < lista.length; i++) {
    const f = lista[i];
    if (f.ate == null || hojeIso <= f.ate) {
      idxAtual = i;
      break;
    }
  }

  // Se passou de todas as datas limites, a última faixa é a vigente
  if (idxAtual === -1) {
    idxAtual = lista.length - 1;
  }

  const faixaAtual = lista[idxAtual];
  const proximaFaixa = idxAtual < lista.length - 1 ? lista[idxAtual + 1] : null;

  let proximaMudanca: ProximaMudancaFaixa | null = null;
  if (proximaFaixa && faixaAtual.ate != null) {
    proximaMudanca = {
      data: faixaAtual.ate,
      valorCentavos: proximaFaixa.valorCentavos,
      ...(proximaFaixa.regra ? { regra: proximaFaixa.regra } : {}),
    };
  }

  // Cálculo da economia se pagar hoje:
  // 1. Se a faixa atual for 'desconto', compara com a faixa 'normal' (ou com a próxima faixa se for maior).
  // 2. Se a faixa atual for 'normal' e a próxima for mais cara (ex: multa com desconto até o vencimento onde depois do vencimento sobe sem desconto).
  let economiaSePagarHoje = 0;
  const faixaNormal = lista.find((f) => f.tipo === "normal");

  if (faixaAtual.tipo === "desconto" && faixaNormal && faixaNormal.valorCentavos > faixaAtual.valorCentavos) {
    economiaSePagarHoje = faixaNormal.valorCentavos - faixaAtual.valorCentavos;
  } else if (proximaFaixa && proximaFaixa.valorCentavos > faixaAtual.valorCentavos) {
    economiaSePagarHoje = proximaFaixa.valorCentavos - faixaAtual.valorCentavos;
  }

  return {
    valorCentavos: faixaAtual.valorCentavos,
    faixaAtual,
    proximaMudanca,
    economiaSePagarHoje,
  };
}

/** Complemento curto do valor que vem depois: "+ R$ 0,31/dia" ou "+ juros". */
export function sufixoEncargo(regra: RegraEncargo | undefined, formatar: (c: number) => string): string {
  if (!regra) return "";
  if (regra.jurosDiaCentavos != null) return ` + ${formatar(regra.jurosDiaCentavos)}/dia`;
  if (regra.jurosDiaPpm != null || regra.jurosMesBp != null) return " + juros";
  return "";
}
