import type { ContaSaida } from "@/types/domain";
import { ehAnulada, estaPaga, ordenarContasDoMes, proximaAcao } from "./contas";

const TAMANHO_DEPOIS = 3;

export interface FilaAgora {
  /** A conta da vez; `null` quando nada está pendente. */
  foco: ContaSaida | null;
  /** As próximas, na ordem em que vão virar a da vez (máx. 3). */
  depois: ContaSaida[];
  pagas: number;
  total: number;
}

/**
 * Ordem da opção «Agora» da Visão Geral: a conta da vez segue `proximaAcao`
 * (menor data efetiva). «Pular por agora» só manda a conta para o fim nesta
 * sessão; se tudo foi pulado, a mais urgente volta.
 */
export function filaAgora(contas: ContaSaida[], hoje: Date, pulados: ReadonlySet<string>): FilaAgora {
  const ativas = contas.filter((c) => !ehAnulada(c));
  const pendentes = ativas.filter((c) => !estaPaga(c));
  const naoPulados = pendentes.filter((c) => !pulados.has(c.id));
  const foco = proximaAcao(naoPulados, hoje) ?? proximaAcao(pendentes, hoje);

  const ordem = ordenarContasDoMes(
    pendentes.filter((c) => c.id !== foco?.id),
    hoje,
  );
  const seguintes = [...ordem.filter((c) => !pulados.has(c.id)), ...ordem.filter((c) => pulados.has(c.id))];

  return {
    foco,
    depois: seguintes.slice(0, TAMANHO_DEPOIS),
    pagas: ativas.length - pendentes.length,
    total: ativas.length,
  };
}
