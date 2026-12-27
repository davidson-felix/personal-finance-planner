import { useMemo } from "react";
import { type CalculadoraComSelo, type ContasDoSelo, type Selo, selo } from "./selo";

/**
 * Selo da resposta julgado com a entrada que gerou o resultado (`entradaDoResultado`,
 * não a que está sendo digitada) e estável por valor: a resposta memoizada só
 * re-renderiza quando o tom ou o texto mudam.
 */
export function useSelo<C extends Exclude<CalculadoraComSelo, "conversor">>(
  calculadora: C,
  entrada: ContasDoSelo[C][0] | null,
  resultado: ContasDoSelo[C][1] | undefined,
): Selo | undefined {
  const s = resultado && entrada ? selo(calculadora, entrada, resultado) : undefined;
  const tom = s?.tom;
  const texto = s?.texto;
  return useMemo<Selo | undefined>(() => (tom && texto !== undefined ? { tom, texto } : undefined), [tom, texto]);
}
