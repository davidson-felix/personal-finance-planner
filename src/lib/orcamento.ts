import { diasAteVencimento, estaPaga, valorExibido } from "@/lib/contas";
import { ORDEM_MESES } from "@/lib/format";
import type { ContaSaida } from "@/types/domain";

/** FNV-1a de 32 bits em base 36: curto e estável entre renders. */
function hashCurto(texto: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < texto.length; i++) {
    h ^= texto.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * Slug seguro para usar como `id` HTML: só ASCII, sem acentos, espaços → hífens.
 * O sufixo vem da categoria original: "Água" (dicionário) e "agua" (avulso) viram
 * linhas diferentes e, sem ele, dividiam o mesmo `id` — o foco ia para a linha errada.
 */
export function slugCategoria(categoria: string): string {
  const legivel =
    categoria
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "categoria";
  return `${legivel}-${hashCurto(categoria)}`;
}

export type StatusOrcamento = "sem" | "ok" | "alerta" | "limite" | "estourou";

export interface LinhaOrcamento {
  categoria: string;
  orcadoCentavos: number | null;
  realizadoCentavos: number;
  /** Realizado/orçado em % inteiro truncado, nunca abaixo de 0 (pode passar de 100); null sem meta ou com meta zero. */
  percentual: number | null;
  status: StatusOrcamento;
}

/**
 * Status por multiplicação cruzada em inteiros, nunca por razão em float:
 * 80% cravado é "alerta" e 79,99% é "ok", sem erro de arredondamento na
 * fronteira. Gasto igual à meta é "limite", sem alarme (decisão de produto,
 * 28/10/2026); "estourou" só com gasto maior. Meta zero com gasto estoura na
 * hora (não há limite a atingir); sem gasto, é "ok".
 */
function statusDe(orcado: number | null, realizado: number): StatusOrcamento {
  if (orcado == null) return "sem";
  if (realizado <= 0) return "ok";
  if (realizado > orcado) return "estourou";
  if (realizado === orcado) return "limite";
  return realizado * 5 >= orcado * 4 ? "alerta" : "ok";
}

/**
 * a.realizado/a.orcado comparado a b.realizado/b.orcado sem dividir (meta zero = infinito).
 * Em BigInt: perto de R$ 30 milhões o produto passa de 2⁵³ e o float empatava razões diferentes (B16).
 */
function compararRazao(a: LinhaOrcamento, b: LinhaOrcamento): number {
  const diferenca =
    BigInt(b.realizadoCentavos) * BigInt(a.orcadoCentavos ?? 0) -
    BigInt(a.realizadoCentavos) * BigInt(b.orcadoCentavos ?? 0);
  return diferenca > 0n ? 1 : diferenca < 0n ? -1 : 0;
}

/**
 * Comparativo orçado x realizado por categoria, no mês selecionado. Porte
 * de `comparativoOrcamento` (`renderer.js:912-944` do app original) — entra
 * toda categoria com meta definida OU com gasto no mês, nunca as ~12 do
 * dicionário inteiro sem contexto. Ordenado da mais estourada para a menos,
 * com as sem meta por último (maior gasto primeiro). Cada conta entra pelo
 * `valorExibido` em `hoje`, o mesmo número da linha no Extrato. Pura: recebe
 * os dados já carregados, sem chamar `invoke` — testável isolada.
 */
export function comparativoOrcamento(
  contasMes: ContaSaida[],
  metas: Record<string, number>,
  hoje: Date | string = new Date(),
): LinhaOrcamento[] {
  const realizadoPorCategoria: Record<string, number> = {};
  for (const c of contasMes) {
    const valor = valorExibido(c, hoje);
    if (valor == null) continue;
    const categoria = c.categoria || "Outros";
    realizadoPorCategoria[categoria] = (realizadoPorCategoria[categoria] ?? 0) + valor;
  }

  const categorias = new Set([...Object.keys(metas), ...Object.keys(realizadoPorCategoria)]);

  const linhas: LinhaOrcamento[] = [...categorias].map((categoria) => {
    const orcado = metas[categoria] ?? null;
    const realizado = realizadoPorCategoria[categoria] ?? 0;
    // Estorno não vira "−5 %": o valor negativo já aparece na coluna de dinheiro (D1).
    const percentual = orcado != null && orcado > 0 ? Math.max(0, Math.floor((realizado * 100) / orcado)) : null;
    return {
      categoria,
      orcadoCentavos: orcado,
      realizadoCentavos: realizado,
      percentual,
      status: statusDe(orcado, realizado),
    };
  });

  linhas.sort((a, b) => {
    const aSem = a.orcadoCentavos == null;
    const bSem = b.orcadoCentavos == null;
    if (aSem !== bSem) return aSem ? 1 : -1;
    const porRazao = aSem ? 0 : compararRazao(a, b);
    return porRazao !== 0 ? porRazao : b.realizadoCentavos - a.realizadoCentavos;
  });

  return linhas;
}

export interface ContaDoMes {
  /** Soma das metas (meta zero entra como zero). */
  metaTotal: number;
  /** Gasto do mês em todas as categorias, com e sem meta. */
  gasto: number;
  /** Gasto sem meta + o que passou das metas: o que ficou fora do que foi planejado. */
  fora: number;
  /** O que ainda cabe nas metas (meta − gasto, só onde sobra). */
  aGastar: number;
  /** receita − metas − fora; negativo quando metas e excessos passam da receita. */
  semDestino: number;
}

/**
 * A conta única do topo da aba: `fora` = gasto sem
 * meta + o que passou das metas; `semDestino` = receita − metas − fora. Fecha
 * sempre: gasto + aGastar + semDestino = receita. `null` sem receita — a UI pede a
 * receita, nunca assume zero.
 */
export function contaDoMes(linhas: LinhaOrcamento[], receitaCentavos: number | null): ContaDoMes | null {
  if (receitaCentavos == null) return null;
  let metaTotal = 0;
  let gasto = 0;
  let fora = 0;
  let aGastar = 0;
  for (const l of linhas) {
    gasto += l.realizadoCentavos;
    if (l.orcadoCentavos == null) {
      fora += l.realizadoCentavos;
      continue;
    }
    metaTotal += l.orcadoCentavos;
    const diferenca = l.orcadoCentavos - l.realizadoCentavos;
    if (diferenca > 0) aGastar += diferenca;
    else fora -= diferenca;
  }
  return { metaTotal, gasto, fora, aGastar, semDestino: receitaCentavos - metaTotal - fora };
}

export type MotivoPedeVoce =
  | { tipo: "passou"; centavos: number }
  | { tipo: "semValor"; contas: number }
  | { tipo: "semMeta" };

export interface PedeVoce {
  categoria: string;
  motivos: MotivoPedeVoce[];
}

/**
 * Categorias que pedem ação no mês: passou da meta, tem conta sem valor (fora da
 * conta do topo) ou tem gasto sem meta. «No limite» e «perto do limite» não entram.
 * Na ordem de `linhas`; categorias que só têm conta sem valor (sem linha) vêm
 * depois, por nome. Mesmo `valorExibido` em `hoje` do comparativo.
 */
export function pedemVoce(
  linhas: LinhaOrcamento[],
  contasMes: ContaSaida[],
  hoje: Date | string = new Date(),
): PedeVoce[] {
  const semValorPorCategoria = new Map<string, number>();
  for (const c of contasMes) {
    if (valorExibido(c, hoje) != null) continue;
    const categoria = c.categoria || "Outros";
    semValorPorCategoria.set(categoria, (semValorPorCategoria.get(categoria) ?? 0) + 1);
  }

  const resultado: PedeVoce[] = [];
  const vistas = new Set<string>();
  for (const l of linhas) {
    vistas.add(l.categoria);
    const motivos: MotivoPedeVoce[] = [];
    if (l.status === "estourou") motivos.push({ tipo: "passou", centavos: l.realizadoCentavos - (l.orcadoCentavos ?? 0) });
    const semValor = semValorPorCategoria.get(l.categoria);
    if (semValor) motivos.push({ tipo: "semValor", contas: semValor });
    if (l.status === "sem" && l.realizadoCentavos > 0) motivos.push({ tipo: "semMeta" });
    if (motivos.length > 0) resultado.push({ categoria: l.categoria, motivos });
  }

  const restantes = [...semValorPorCategoria].filter(([categoria]) => !vistas.has(categoria));
  restantes.sort(([a], [b]) => a.localeCompare(b, "pt-BR"));
  for (const [categoria, contas] of restantes) {
    resultado.push({ categoria, motivos: [{ tipo: "semValor", contas }] });
  }
  return resultado;
}

export interface ItemVencimento {
  linha: LinhaOrcamento;
  /** Menor vencimento (ISO) entre as contas da categoria; null nos grupos sem data. */
  vencimento: string | null;
}

export interface ListaPorVencimento {
  /** Vencimento até hoje (inclusive); no mês passado, tudo com data. */
  antes: ItemVencimento[];
  /** Vencimento depois de hoje; no mês futuro, tudo com data. */
  depois: ItemVencimento[];
  /** Categorias com conta no mês, nenhuma com vencimento. */
  semData: ItemVencimento[];
  /** Categorias com meta e nenhuma conta no mês. */
  semConta: ItemVencimento[];
  /** Mês corrente: primeira depois de hoje; mês futuro: a primeira do mês; senão null. */
  proxima: ItemVencimento | null;
  /** Dias de hoje até `proxima`, só no mês corrente. */
  diasAteProxima: number | null;
  /** Onde a lista põe o marcador: entre antes e depois, no topo (futuro) ou no fim (passado). */
  divisor: "hoje" | "inicio" | "fim";
}

/**
 * A lista da aba pela data de vencimento (plano-redesenho-orcamentos.md §3.2). Cada
 * categoria entra pelo menor vencimento das contas dela no mês, comparado pela data
 * inteira: uma conta de outubro que vence em 5 de novembro fica depois do dia 31.
 * Empate pelo nome. Os grupos sem data mantêm a ordem de `linhas`. Categoria só com
 * conta sem valor (sem linha no comparativo) entra como "sem", com realizado zero,
 * para a lista mostrar o que `pedemVoce` aponta. `mes` é a chave de três letras (OUT).
 */
export function porVencimento(
  linhas: LinhaOrcamento[],
  contasMes: ContaSaida[],
  hoje: Date,
  ano: string,
  mes: string,
): ListaPorVencimento {
  const vencimentoPorCategoria = new Map<string, string | null>();
  for (const c of contasMes) {
    const categoria = c.categoria || "Outros";
    const atual = vencimentoPorCategoria.get(categoria) ?? null;
    const menor = c.vencimento && (atual == null || c.vencimento < atual) ? c.vencimento : atual;
    vencimentoPorCategoria.set(categoria, menor);
  }

  const todas = [...linhas];
  const comLinha = new Set(linhas.map((l) => l.categoria));
  const semLinha = [...vencimentoPorCategoria.keys()].filter((categoria) => !comLinha.has(categoria));
  semLinha.sort((a, b) => a.localeCompare(b, "pt-BR"));
  for (const categoria of semLinha) {
    todas.push({ categoria, orcadoCentavos: null, realizadoCentavos: 0, percentual: null, status: "sem" });
  }

  const comData: ItemVencimento[] = [];
  const semData: ItemVencimento[] = [];
  const semConta: ItemVencimento[] = [];
  for (const linha of todas) {
    if (!vencimentoPorCategoria.has(linha.categoria)) semConta.push({ linha, vencimento: null });
    else {
      const vencimento = vencimentoPorCategoria.get(linha.categoria) ?? null;
      (vencimento ? comData : semData).push({ linha, vencimento });
    }
  }
  comData.sort(
    (a, b) =>
      (a.vencimento ?? "").localeCompare(b.vencimento ?? "") || a.linha.categoria.localeCompare(b.linha.categoria, "pt-BR"),
  );

  // Mês da lista comparado ao de hoje em número (ano × 12 + mês), sem fuso: hoje é data local.
  const mesDaLista = Number(ano) * 12 + ORDEM_MESES.indexOf(mes as (typeof ORDEM_MESES)[number]);
  const mesDeHoje = hoje.getFullYear() * 12 + hoje.getMonth();
  const base = { semData, semConta };

  if (mesDaLista < mesDeHoje) {
    return { ...base, antes: comData, depois: [], proxima: null, diasAteProxima: null, divisor: "fim" };
  }
  if (mesDaLista > mesDeHoje) {
    return { ...base, antes: [], depois: comData, proxima: comData[0] ?? null, diasAteProxima: null, divisor: "inicio" };
  }
  const antes = comData.filter((i) => diasAteVencimento(i.vencimento ?? "", hoje) <= 0);
  const depois = comData.slice(antes.length);
  const proxima = depois[0] ?? null;
  return {
    ...base,
    antes,
    depois,
    proxima,
    diasAteProxima: proxima?.vencimento ? diasAteVencimento(proxima.vencimento, hoje) : null,
    divisor: "hoje",
  };
}

/**
 * Total realizado do mês (pago + pendente): a mesma soma de
 * `realizadoCentavos` de todas as linhas de `comparativoOrcamento`, sem
 * montar as linhas — categoria não muda o total e metas nem entram na
 * conta. Pra quem só precisa do número (capacidade de aporte).
 */
export function somarRealizado(contasMes: ContaSaida[], hoje: Date | string = new Date()): number {
  let total = 0;
  for (const c of contasMes) {
    total += valorExibido(c, hoje) ?? 0;
  }
  return total;
}

/**
 * Soma apenas as contas pagas do mês (segundo `estaPaga`), avaliadas por `valorExibido(c, hoje)`.
 * Usado pelo saldo na conta agora (receita − contas pagas − já aportado).
 */
export function somarPagas(contasMes: ContaSaida[], hoje: Date | string = new Date()): number {
  let total = 0;
  for (const c of contasMes) {
    if (estaPaga(c)) {
      total += valorExibido(c, hoje) ?? 0;
    }
  }
  return total;
}

/**
 * Capacidade de Aporte Estimada = receita mensal prevista menos o total já
 * pago + pendente do mês (`totalGastoCentavos`, soma de `realizadoCentavos`
 * de `comparativoOrcamento` — já cobre pago e pendente juntos, então não
 * duplica a definição de "gasto do mês"). `null` sem receita configurada —
 * a UI pede pra configurar, nunca assume `0` de receita.
 */
export function calcularCapacidadeAporte(
  receitaPrevistaCentavos: number | null,
  totalGastoCentavos: number,
): number | null {
  return receitaPrevistaCentavos == null ? null : receitaPrevistaCentavos - totalGastoCentavos;
}

