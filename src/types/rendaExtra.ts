/** Origem de uma renda extra: lida de um comprovante na pasta Renda Extra ou digitada à mão. */
export type OrigemRendaExtra = "comprovante" | "manual";

export interface LinhaRendaExtraDto {
  id: number;
  ano: string;
  mes: string;
  valorLiquidoCentavos: number;
  descricao: string;
  origem: OrigemRendaExtra;
  caminhoDocumento: string | null;
  hashSha256: string | null;
  confirmadoEm: string;
  desfeitoEm: string | null;
}

export interface NaoLidoRendaExtra {
  arquivo: string;
  motivo: string;
}

export interface ResumoLeituraRendaExtra {
  gravados: number;
  jaConhecidos: number;
  aConfirmar: number;
  naoLidos: NaoLidoRendaExtra[];
}

export interface NovaRendaExtra {
  ano: string;
  mes: string;
  valorCentavos: number;
  descricao: string;
}

export type MotivoCandidato = "nome" | "recebido" | "enviado_na_pasta" | "leitura_incerta";

export interface CandidatoRendaExtra {
  id: number;
  ano: string;
  mes: string;
  valorCentavos: number | null;
  descricao: string;
  motivo: MotivoCandidato;
  arquivo: string;
}

export interface ListaRendaExtra {
  linhas: LinhaRendaExtraDto[];
  aConfirmar: CandidatoRendaExtra[];
}

export type DecisaoCandidato = "somar" | "recusar" | "reabrir";

export interface DecidirCandidatoPayload {
  id: number;
  decisao: DecisaoCandidato;
  valorCentavos?: number | null;
}
