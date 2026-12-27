import type { ResumoTriagem } from "@/hooks/useCaixaEntrada";

/** Sem verificação há mais que isto, a ronda da Caixa parou e o rodapé avisa. */
const LIMITE_SEM_VERIFICAR_S = 3600;

const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

/** Frase do toast depois de organizar: o que foi para as pastas e o que espera confirmação. */
export function mensagemOrganizar(r: ResumoTriagem): string {
  if (r.movidos === 0 && r.pendentes === 0) return "Caixa vazia. Nada para organizar.";
  const partes: string[] = [];
  if (r.movidos > 0) partes.push(`${plural(r.movidos, "comprovante organizado", "comprovantes organizados")}`);
  if (r.pendentes > 0) partes.push(`${r.pendentes} para confirmar`);
  return partes.join(" · ");
}

export type EstadoDaCaixa = "sem-dado" | "em-dia" | "parada";

/** `ultima` em segundos desde 1970 (0: nenhuma triagem nesta abertura). */
export function estadoDaCaixa(ultima: number, agoraS: number): EstadoDaCaixa {
  if (ultima <= 0) return "sem-dado";
  return agoraS - ultima > LIMITE_SEM_VERIFICAR_S ? "parada" : "em-dia";
}
