export const MESES_SIGLAS = [
  "jan",
  "fev",
  "mar",
  "abr",
  "mai",
  "jun",
  "jul",
  "ago",
  "set",
  "out",
  "nov",
  "dez",
] as const;

export const MESES_CHAVES = [
  "JAN",
  "FEV",
  "MAR",
  "ABR",
  "MAI",
  "JUN",
  "JUL",
  "AGO",
  "SET",
  "OUT",
  "NOV",
  "DEZ",
] as const;

export const MESES_NOMES = [
  "Janeiro",
  "Fevereiro",
  "Março",
  "Abril",
  "Maio",
  "Junho",
  "Julho",
  "Agosto",
  "Setembro",
  "Outubro",
  "Novembro",
  "Dezembro",
] as const;

export function converterMesParaNumero(mes: string | number): number {
  if (typeof mes === "number") {
    if (mes >= 1 && mes <= 12) return mes;
    return 1;
  }
  const limpo = mes.trim().toLowerCase();
  const num = parseInt(limpo, 10);
  if (!Number.isNaN(num) && num >= 1 && num <= 12) return num;

  const idxSigla = MESES_SIGLAS.indexOf(limpo as (typeof MESES_SIGLAS)[number]);
  if (idxSigla >= 0) return idxSigla + 1;

  const idxNome = MESES_NOMES.findIndex((n) => n.toLowerCase().startsWith(limpo));
  if (idxNome >= 0) return idxNome + 1;

  return 1;
}

export function numeroParaSigla(num: number): string {
  if (num >= 1 && num <= 12) return MESES_SIGLAS[num - 1];
  return "jan";
}

export interface ItemGradeMes {
  numero: number;
  sigla: string;
  nome: string;
  chave: string;
  disponivel: boolean;
  ehHoje: boolean;
  selecionado: boolean;
}

export interface ObterGradeMesesParams {
  ano: number;
  mesSelecionado?: string | number;
  mesesDisponiveis?: string[] | ((ano: number, mes: number | string) => boolean);
  mesDisponivel?: (ano: number, mes: number | string) => boolean;
  hoje?: Date;
}

export function obterGradeMeses({
  ano,
  mesSelecionado,
  mesesDisponiveis,
  mesDisponivel,
  hoje = new Date(),
}: ObterGradeMesesParams): ItemGradeMes[] {
  const numSelecionado = mesSelecionado ? converterMesParaNumero(mesSelecionado) : undefined;
  const hojeAno = hoje.getFullYear();
  const hojeMesNum = hoje.getMonth() + 1;

  const fnDisponivel =
    mesDisponivel ?? (typeof mesesDisponiveis === "function" ? mesesDisponiveis : null);

  let conjuntoDisponiveis: Set<number> | null = null;

  if (Array.isArray(mesesDisponiveis)) {
    const itensComAno = mesesDisponiveis.filter((m) => m.includes("-") || m.includes("/"));
    if (itensComAno.length > 0) {
      const mesesDesteAno = itensComAno
        .map((item) => {
          const [anoStr, mesStr] = item.split(/[-/]/);
          if (parseInt(anoStr, 10) === ano) {
            return converterMesParaNumero(mesStr);
          }
          return null;
        })
        .filter((n): n is number => n !== null);
      conjuntoDisponiveis = new Set(mesesDesteAno);
    } else {
      conjuntoDisponiveis = new Set(mesesDisponiveis.map((m) => converterMesParaNumero(m)));
    }
  }

  return MESES_SIGLAS.map((sigla, index) => {
    const numero = index + 1;
    let disponivel = true;
    if (fnDisponivel) {
      disponivel = fnDisponivel(ano, numero);
    } else if (conjuntoDisponiveis !== null) {
      disponivel = conjuntoDisponiveis.has(numero);
    }
    const ehHoje = ano === hojeAno && numero === hojeMesNum;
    const selecionado = numSelecionado === numero;

    return {
      numero,
      sigla,
      nome: MESES_NOMES[index],
      chave: MESES_CHAVES[index],
      disponivel,
      ehHoje,
      selecionado,
    };
  });
}

export function trocarAno(ano: number, delta: number): number {
  return ano + delta;
}

export function obterHojePeriodo(hoje: Date = new Date()): { ano: string; mes: string; mesNumero: number } {
  const mesNum = hoje.getMonth() + 1;
  return {
    ano: String(hoje.getFullYear()),
    mes: numeroParaSigla(mesNum),
    mesNumero: mesNum,
  };
}


