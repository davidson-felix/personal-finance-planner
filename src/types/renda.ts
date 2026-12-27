/** Espelho de `src-tauri/src/renda/tipos.rs`; `tests.rs` (Rust) trava as chaves. */

export type TipoReceitaExtra = "freelance" | "venda" | "outro";

/** `ultimo_contracheque`: mês sem contracheque, estimado pelo líquido do último contracheque guardado. */
export type BaseRenda = "contracheque" | "ultimo_contracheque" | "prevista" | "nenhuma";

export interface LinhaReceitaExtraDto {
  id: number;
  dataRecebimento: string;
  valorCentavos: number;
  descricao: string;
  tipo: TipoReceitaExtra;
  criadoEm: string;
}

export interface RendaDoMesDto {
  ano: string;
  mes: string;
  contrachequeCentavos: number | null;
  extrasCentavos: number;
  previstaCentavos: number | null;
  base: BaseRenda;
  totalCentavos: number | null;
  /** Renda extra ativa do mês, fora de `totalCentavos`. */
  rendaExtraCentavos: number;
}

/** Espelho de `renda/tipos.rs` (contracheque de pagamento do ano); `renda/tests_contracheque.rs` trava as chaves. */
export interface RubricaDoContrachequeDto {
  nome: string;
  categoria: string;
  valorCentavos: number;
}

export interface MesDoContrachequeDto {
  mes: string;
  brutoCentavos: number;
  descontosCentavos: number;
  liquidoCentavos: number;
  saudeCentavos: number;
  emprestimoCentavos: number;
  previdenciaCentavos: number;
  impostoCentavos: number;
  /** O que sobra dos descontos depois das quatro categorias que o extrator reconhece. */
  outrosCentavos: number;
  rubricas: RubricaDoContrachequeDto[];
}

export type MotivoMesFora = "sem_leitura" | "nao_confere";

export interface MesForaDoContrachequeDto {
  mes: string;
  motivo: MotivoMesFora;
}

export interface ContrachequeDoAnoDto {
  meses: MesDoContrachequeDto[];
  /** Meses com contracheque guardado que não entraram na soma. */
  mesesFora: MesForaDoContrachequeDto[];
}
