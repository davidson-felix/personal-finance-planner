/** Espelho de `src-tauri/src/proventos/tipos.rs`; `tests_contrato.rs` (Rust) trava as chaves do lado de lá. */

/** P7 §1.3: distingue o cartão de pendência da Caixa de entrada — nunca um tipo-irmão de `Pendente`. */
export type TipoPendente = "comprovante" | "holeriteMensal" | "receitaRecebida" | "receitaAConfirmar";

export type OrigemProvento = "holerite";

/** Código de `ErroProventos` (P7 §3): texto fixo em português, nunca traduzido no front. */
export type CodigoErroProventos =
  | "fora_do_escopo_permitido"
  | "mes_ja_confirmado"
  | "banco"
  | "receita_extra_invalida"
  | "interno";

export interface ErroProventos {
  codigo: CodigoErroProventos;
  mensagem: string;
}

/** Uma linha ativa ou desfeita de `proventos_historico` (migração 0034). */
export interface LinhaProventosHistoricoDto {
  id: number;
  ano: string;
  mes: string;
  valorLiquidoCentavos: number;
  origem: OrigemProvento;
  caminhoDocumento: string | null;
  hashSha256: string | null;
  confirmadoEm: string;
  desfeitoEm: string | null;
}

export interface ItemLoteHolerite {
  ano: string;
  mes: string;
  valorCentavos: number;
  caminho?: string | null;
}

export interface RecusaLote {
  caminho: string | null;
  codigo: CodigoErroProventos;
}

export interface ResultadoLoteHolerite {
  guardados: LinhaProventosHistoricoDto[];
  recusados: RecusaLote[];
}
