import type { IconTheme } from "@/types/configuracoes";

/** Os três temas que de fato existem; os aliases legados do Rust caem em um deles. */
export type TemaEfetivo = "ouro" | "barras" | "escovado" | "silver" | "copper";

/** Espelha `TemaIcone::do_texto_gravado`: sem leitura ainda, o padrão é o Ouro. */
export function temaEfetivo(tema: IconTheme | undefined): TemaEfetivo {
  if (tema === "barras" || tema === "escovado") return tema;
  if (tema === "silver" || tema === "monogram") return "silver";
  if (tema === "copper" || tema === "prism") return "copper";
  return "ouro";
}
