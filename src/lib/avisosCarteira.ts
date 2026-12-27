import { formatarTempoCotacoes } from "./cotacoes";
import type { StatusB3 } from "@/types/domain";

export type AcaoAviso = "abrir-area-investidor" | "resolver-b3" | "atualizar-cotacoes";

export interface AvisoCarteira {
  id: string;
  texto: string;
  detalhe?: string;
  acao: AcaoAviso;
}

export interface ListarAvisosCarteiraParams {
  statusB3?: StatusB3 | null;
  resumo?: {
    semCotacao?: number;
    semCambio?: number;
    semValor?: number;
  } | null;
  cotacaoAntigaIso?: string | null;
  agora?: Date;
}

/**
 * Lista todos os avisos pendentes da Carteira com ordem estável e ações tipadas.
 */
export function listarAvisosCarteira({
  statusB3,
  resumo,
  cotacaoAntigaIso,
  agora = new Date(),
}: ListarAvisosCarteiraParams): AvisoCarteira[] {
  const avisos: AvisoCarteira[] = [];

  // 1. statusB3.avisoMensal → «Baixe a Movimentação da B3 do mês» (detalhe: período; ações: abrir Área do Investidor e importar).
  if (statusB3?.avisoMensal) {
    avisos.push({
      id: "b3-aviso-mensal",
      texto: "Baixe a Movimentação da B3 do mês",
      detalhe: "período: dia 1º do mês passado até hoje",
      acao: "abrir-area-investidor",
    });
  }

  // 2. semVinculo.length + incompletos.length > 0 → «N ativos da B3 para resolver».
  const pendenciasB3 = (statusB3?.semVinculo?.length ?? 0) + (statusB3?.incompletos?.length ?? 0);
  if (pendenciasB3 > 0) {
    avisos.push({
      id: "b3-pendencias",
      texto: `${pendenciasB3} ${pendenciasB3 === 1 ? "ativo da B3 para resolver" : "ativos da B3 para resolver"}`,
      acao: "resolver-b3",
    });
  }

  // 3. rendaFixaAberta.length > 0 → «N investimentos de renda fixa ainda não aparecem aqui» (informativo, ação «Ver»).
  const rf = statusB3?.rendaFixaAberta?.length ?? 0;
  if (rf > 0) {
    avisos.push({
      id: "b3-renda-fixa",
      texto: `${rf} ${rf === 1 ? "investimento de renda fixa ainda não aparece aqui" : "investimentos de renda fixa ainda não aparecem aqui"}`,
      acao: "resolver-b3",
    });
  }

  // 4. resumo.semCotacao > 0 / resumo.semCambio > 0 → «N sem cotação, fora do total» / «N sem câmbio, fora do total» → Atualizar cotações.
  const semCotacao = resumo?.semCotacao ?? 0;
  if (semCotacao > 0) {
    avisos.push({
      id: "sem-cotacao",
      texto: `${semCotacao} sem cotação, fora do total`,
      acao: "atualizar-cotacoes",
    });
  }

  const semCambio = resumo?.semCambio ?? 0;
  if (semCambio > 0) {
    avisos.push({
      id: "sem-cambio",
      texto: `${semCambio} sem câmbio, fora do total`,
      acao: "atualizar-cotacoes",
    });
  }

  // 5. Cotação mais antiga acima de 24 h (mesma regra de formatarTempoCotacoes, importada, não copiada) → «Cotações de mais de um dia» → Atualizar.
  if (cotacaoAntigaIso) {
    const info = formatarTempoCotacoes(cotacaoAntigaIso, agora);
    if (info.desatualizada) {
      avisos.push({
        id: "cotacoes-antigas",
        texto: "Cotações de mais de um dia",
        acao: "atualizar-cotacoes",
      });
    }
  }

  return avisos;
}
