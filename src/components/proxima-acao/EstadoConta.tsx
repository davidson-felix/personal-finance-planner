import { diasAteVencimento } from "@/lib/contas";
import type { ContaSaida } from "@/types/domain";

export type TomEstado = "atrasada" | "hoje" | "semana" | "depois";

const DIAS_SEMANA = 7;

/** Prazo da conta pendente em palavras; a cor repete o texto, nunca o substitui. */
export function estadoDaConta(conta: ContaSaida, hoje: Date): { tom: TomEstado; texto: string } {
  if (!conta.vencimento) return { tom: "depois", texto: "Sem vencimento" };
  const dias = diasAteVencimento(conta.vencimento, hoje);
  if (dias < 0) {
    const atras = -dias;
    return { tom: "atrasada", texto: `Atrasada há ${atras} ${atras === 1 ? "dia" : "dias"}` };
  }
  if (dias === 0) return { tom: "hoje", texto: "Vence hoje" };
  const texto = dias === 1 ? "Vence amanhã" : `Vence em ${dias} dias`;
  return { tom: dias <= DIAS_SEMANA ? "semana" : "depois", texto };
}
