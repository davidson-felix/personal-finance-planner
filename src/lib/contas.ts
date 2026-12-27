import { ORDEM_MESES } from "@/lib/format";
import { valorDevido } from "@/lib/faixas";
import type { ContaSaida, TotalMes } from "@/types/domain";

/**
 * Espelha `esta_paga` (`src-tauri/src/contas/mod.rs`) — única fonte da regra
 * do que "pago" significa: status manual "pago" (case-insensitive), o único
 * valor que a UI grava hoje em `conta_overrides.status`, ou comprovante com
 * `dataPagamento` preenchida.
 */
export function estaPaga(conta: ContaSaida): boolean {
  return (
    conta.statusManual?.trim().toLowerCase() === "pago" ||
    Boolean(conta.dataPagamento?.trim())
  );
}

/**
 * Conta anulada/cancelada (valor R$ 0,00 confirmado sem obrigação de pagamento).
 */
export function ehAnulada(conta: ContaSaida): boolean {
  return conta.origem === "anulada";
}

/**
 * O comprovante é a prova do pagamento; a tela não o desfaz.
 * Mesmo se `statusManual` também estiver `"pago"`, a existência de `dataPagamento`
 * impede voltar a pendente.
 */
export function pagaPorComprovante(conta: ContaSaida): boolean {
  return Boolean(conta.dataPagamento?.trim());
}

/**
 * Quanto a conta vale na tela, nos totais e no relatório (decisão de produto,
 * 09/10/2026): valor digitado à mão vence; conta paga fica com o valor
 * consolidado (o do comprovante, quando houver); pendente vale a faixa
 * vigente em `hoje`. Espelho de `valor_exibido` (`src-tauri/src/contas/mod.rs`).
 */
export function valorExibido(conta: ContaSaida, hoje?: Date | string): number | null {
  if (conta.valorManual || estaPaga(conta)) return conta.valorFinal;
  return valorDevido(conta.faixas, hoje)?.valorCentavos ?? conta.valorFinal;
}

/**
 * O ponto de "confiança baixa" ao lado do valor só aparece onde ainda pode
 * mudar alguma decisão: conta não paga (pendente/vencida) OU da competência
 * atual. Conta paga de mês passado já foi resolvida — o dado continua lá,
 * só o aviso some. Divergência tem aviso próprio e prevalece.
 */
export function mostrarAvisoConfiancaBaixa(conta: ContaSaida, hoje: Date): boolean {
  if (!conta.confiancaBaixa || conta.valoresDivergentes) return false;
  if (!estaPaga(conta)) return true;
  return (
    conta.competenciaAno === String(hoje.getFullYear()) &&
    conta.competenciaMes === ORDEM_MESES[hoje.getMonth()]
  );
}

/**
 * Conta sem valor porque algum PDF dela não abriu por senha — a tela manda
 * configurar a senha do emissor em vez de mostrar só "—".
 */
export function temPdfComSenha(conta: ContaSaida): boolean {
  return conta.valorFinal == null && conta.arquivos.some((a) => a.pdfComSenha);
}

export interface ResumoPendente {
  centavos: number;
  quantidade: number;
}

/**
 * Quanto ainda falta pagar no mês — mesma contagem de "pendentes" usada em
 * `montar_relatorio` (`relatorio/mod.rs`): conta sem valor lançado OU com
 * valor mas ainda não paga. A soma em centavos só entra com o que já tem
 * valor: um "falta lançar" não pode virar dinheiro no card. Soma o
 * `valorExibido`, o mesmo número da linha no Extrato.
 */
export function resumoPendente(contas: ContaSaida[], hoje: Date | string = new Date()): ResumoPendente {
  let centavos = 0;
  let quantidade = 0;
  for (const conta of contas) {
    if (ehAnulada(conta)) continue;
    const paga = estaPaga(conta);
    const valor = valorExibido(conta, hoje);
    if (valor != null && !paga) centavos += valor;
    if (valor == null || !paga) quantidade += 1;
  }
  return { centavos, quantidade };
}

/**
 * Data efetiva de uma conta pendente:
 * fim do desconto vigente (`faixaAtual.ate`) quando há desconto vigente com
 * economia > 0; senão `vencimento`. Sem data vai para o fim (`null`).
 */
export function dataEfetiva(conta: ContaSaida, hoje?: Date | string): string | null {
  if (estaPaga(conta)) return conta.vencimento ?? null;
  const dev = valorDevido(conta.faixas, hoje);
  if (dev != null && dev.economiaSePagarHoje > 0 && dev.faixaAtual.ate != null) {
    return dev.faixaAtual.ate;
  }
  return conta.vencimento ?? null;
}

/**
 * Ordena as contas pela data efetiva de vencimento mais próxima (prazo do
 * desconto vigente com economia > 0; senão vencimento). Sem data vai para
 * o final. Empates mantêm a ordem original.
 */
export function ordenarContasDoMes(contas: ContaSaida[], hoje?: Date | string): ContaSaida[] {
  return [...contas].sort((a, b) => {
    const dataA = dataEfetiva(a, hoje);
    const dataB = dataEfetiva(b, hoje);

    if (dataA == null && dataB == null) return 0;
    if (dataA == null) return 1;
    if (dataB == null) return -1;
    return dataA.localeCompare(dataB);
  });
}

const MS_POR_DIA = 24 * 60 * 60 * 1000;
const DIAS_ALERTA_VENCIMENTO = 7;

function paraDataUtc(iso: string): number {
  const [ano, mes, dia] = iso.split("-").map(Number);
  return Date.UTC(ano, mes - 1, dia);
}

export type SituacaoVencimento = "paga" | "vencida" | "em-breve" | "a-vencer";

export function diasAteVencimento(vencimentoIso: string, hoje: Date = new Date()): number {
  const vencUtc = paraDataUtc(vencimentoIso);
  const hojeUtc = Date.UTC(hoje.getFullYear(), hoje.getMonth(), hoje.getDate());
  return Math.round((vencUtc - hojeUtc) / MS_POR_DIA);
}

/**
 * Situação do vencimento da conta em quatro estados:
 * - "paga": conta já quitada
 * - "vencida": não paga e vencimento anterior a hoje (data local)
 * - "em-breve": não paga e vence hoje ou nos próximos DIAS_ALERTA_VENCIMENTO (7) dias
 * - "a-vencer": não paga e com vencimento futuro (> 7 dias) ou ainda sem vencimento
 */
export function situacaoVencimento(
  vencimentoIso: string | null | undefined,
  paga: boolean,
  hoje: Date = new Date(),
): SituacaoVencimento {
  if (paga) return "paga";
  if (!vencimentoIso) return "a-vencer";
  const diffDias = diasAteVencimento(vencimentoIso, hoje);
  if (diffDias < 0) return "vencida";
  if (diffDias <= DIAS_ALERTA_VENCIMENTO) return "em-breve";
  return "a-vencer";
}


export interface ResumoMes {
  aPagar: number;
  pago: number;
  total: number;
  vencidas: number;
  emBreve: number;
  semValor: number;
}

/**
 * Totalização do mês para o N2 do Extrato e para o relatório de impressão.
 * `aPagar` soma o `valorExibido` das contas não quitadas (ignora contas sem valor).
 * Contas sem valor exibido são contabilizadas em `semValor`.
 * Contagens de `vencidas` e `emBreve` baseiam-se em `situacaoVencimento`.
 */
export function resumirMes(contas: ContaSaida[], hoje: Date = new Date()): ResumoMes {
  let aPagar = 0;
  let pago = 0;
  let total = 0;
  let vencidas = 0;
  let emBreve = 0;
  let semValor = 0;

  for (const c of contas) {
    const paga = estaPaga(c);
    const anulada = ehAnulada(c);
    const sit = anulada ? "a-vencer" : situacaoVencimento(c.vencimento, paga, hoje);
    const valor = valorExibido(c, hoje);

    if (valor != null) {
      if (paga) {
        pago += valor;
      } else if (!anulada) {
        aPagar += valor;
      }
      total += valor;
    } else if (!anulada) {
      semValor += 1;
    }

    if (!anulada) {
      if (sit === "vencida") {
        vencidas += 1;
      } else if (sit === "em-breve") {
        emBreve += 1;
      }
    }
  }

  return { aPagar, pago, total, vencidas, emBreve, semValor };
}

/**
 * A conta pendente mais urgente do mês pro card "Próxima Ação": segue a
 * menor data efetiva (prazo do desconto vigente quando há economia; senão
 * o vencimento). Empates mantêm a ordem original. `null` quando não há nada
 * pendente no mês.
 */
export function proximaAcao(contas: ContaSaida[], hoje?: Date | string): ContaSaida | null {
  const pendentes = contas.filter((c) => !estaPaga(c) && !ehAnulada(c));
  if (pendentes.length === 0) return null;
  return ordenarContasDoMes(pendentes, hoje)[0] ?? null;
}

/**
 * Média mensal das contas do ano, em centavos — só dos meses com pelo menos
 * uma conta de valor conhecido. Mês sem lançamento, ou só com contas ainda
 * sem valor (`pendentes` = contas com valor `null`), não é "mês de R$ 0":
 * é dado ausente e puxaria a média para baixo. Mês com conta anulada
 * (valor 0 confirmado) entra — aí o zero é real. `null` sem nenhum mês com
 * valor (nunca uma média 0 fabricada). Mesma regra de `vw_gastos_mensais`
 * (0009) e de `vw_calculadora_premissas_mensal` (0014); é a média da Visão
 * do Ano. A Independência Financeira usa a janela móvel de 12 meses
 * (`mediaUltimos12MesesCentavos`).
 */
export function mediaMensalCentavos(totais: Record<string, TotalMes> | undefined): number | null {
  return mediaDosMesesComValor(Object.values(totais ?? {}))?.centavos ?? null;
}

/** Média em centavos e quantos meses entraram nela (os que têm valor conhecido). */
export interface MediaDeMeses {
  centavos: number;
  meses: number;
}

function mediaDosMesesComValor(totais: (TotalMes | undefined)[]): MediaDeMeses | null {
  const meses = totais.filter((t): t is TotalMes => t !== undefined && t.contas - t.pendentes > 0);
  if (meses.length === 0) return null;
  return { centavos: Math.round(meses.reduce((soma, t) => soma + t.total, 0) / meses.length), meses: meses.length };
}

/**
 * Média dos 12 meses encerrados em `mesAtual` (ele incluso), atravessando a
 * virada do ano: `mesAtual` e os anteriores vêm de `totaisDoAno`, o resto da
 * janela de `totaisDoAnoAnterior`. Mesma janela, filtro e arredondamento de
 * `gasto_medio_12m_centavos`/`meses_na_media` em
 * `vw_calculadora_premissas_mensal` (0014). `null` com mês desconhecido ou
 * sem nenhum mês com valor — nunca uma média 0 fabricada.
 */
export function mediaUltimos12MesesCentavos(
  mesAtual: string,
  totaisDoAno: Record<string, TotalMes> | undefined,
  totaisDoAnoAnterior: Record<string, TotalMes> | undefined,
): MediaDeMeses | null {
  const indice = ORDEM_MESES.indexOf(mesAtual.toUpperCase() as (typeof ORDEM_MESES)[number]);
  if (indice < 0) return null;
  const doAnoAnterior = ORDEM_MESES.slice(indice + 1).map((m) => totaisDoAnoAnterior?.[m]);
  const doAno = ORDEM_MESES.slice(0, indice + 1).map((m) => totaisDoAno?.[m]);
  return mediaDosMesesComValor([...doAnoAnterior, ...doAno]);
}
