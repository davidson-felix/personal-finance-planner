/**
 * Marcas do eixo X dos gráficos de simulação, sempre em fronteiras inteiras
 * (mês ou ano). Deixar o Recharts escolher dá 0, 15, 30, 45, 60 meses — que
 * o rótulo em anos arredonda para "0a, 1a, 3a, 4a, 5a" (2,5 → 3, sem "2a").
 */

/** Acima disso o eixo fica apertado e o Recharts começa a esconder marcas. */
const MAX_MARCAS = 7;
/** Prazos até 3 anos: rótulo em meses ("8m"), igual a `formatarEixoMeses`. */
const LIMITE_EIXO_EM_MESES = 36;
const PASSOS_MESES = [1, 2, 3, 6, 12];
const PASSOS_ANOS = [1, 2, 5, 10, 20, 25, 50];
const MESES_POR_ANO = 12;

/** Menor passo da lista que cabe em `MAX_MARCAS` marcas de 0 até `extensao`. */
function escolherPasso(extensao: number, passos: readonly number[]): number {
  return passos.find((p) => Math.floor(extensao / p) + 1 <= MAX_MARCAS) ?? passos[passos.length - 1];
}

/** Marcas a cada `passo` meses de `inicio` até `totalMeses`. */
function sequencia(inicio: number, passo: number, totalMeses: number): number[] {
  const marcas: number[] = [];
  for (let m = inicio; m <= totalMeses; m += passo) marcas.push(m);
  return marcas;
}

/**
 * Marcas onde o ano completo muda: meses `m` em que `mesesAntesDoZero + m`
 * é múltiplo do passo em anos (Idade do Milhão passa a idade atual em meses).
 * Com menos de duas fronteiras no período, o mês 0 entra para o eixo não ficar vazio.
 */
export function ticksAnuais(totalMeses: number, mesesAntesDoZero = 0): number[] {
  if (totalMeses <= 0) return [0];
  const passoMeses = escolherPasso(totalMeses / MESES_POR_ANO, PASSOS_ANOS) * MESES_POR_ANO;
  const primeiro = Math.ceil(mesesAntesDoZero / passoMeses) * passoMeses - mesesAntesDoZero;
  const marcas = sequencia(primeiro, passoMeses, totalMeses);
  return marcas.length >= 2 || marcas[0] === 0 ? marcas : [0, ...marcas];
}

/** Eixo de meses de 0 a `totalMeses`: passos de mês até 3 anos, de ano acima (par de `formatarEixoMeses`). */
export function ticksDoEixoMeses(totalMeses: number): number[] {
  if (totalMeses <= 0) return [0];
  if (totalMeses > LIMITE_EIXO_EM_MESES) return ticksAnuais(totalMeses);
  return sequencia(0, escolherPasso(totalMeses, PASSOS_MESES), totalMeses);
}
