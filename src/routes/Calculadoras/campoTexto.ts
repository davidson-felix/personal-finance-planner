const MENSAGEM_INVALIDO: Record<string, string> = {
  "R$": "Use só números, com vírgula nos centavos (ex.: 1.500,25).",
  "%": "Use só números, com vírgula nas casas (ex.: 10,5).",
  anos: "Use só números (ex.: 30 ou 2,5).",
};

export type UnidadeCampo = "R$" | "%" | "anos";

/** Normaliza o texto ao confirmar (Enter/blur), evitando atualizar quando não houve mudança. */
export function confirmarTexto(
  texto: string,
  definir: (texto: string) => void,
  normalizar?: (texto: string) => string,
): void {
  if (!normalizar) return;
  const novo = normalizar(texto);
  if (novo !== texto) definir(novo);
}

/** Texto acessível associado via `aria-describedby` (erro quando inválido, senão a dica). */
export function descricaoCampo(
  invalido: boolean,
  mensagemInvalido: string | undefined,
  unidade: UnidadeCampo | undefined,
  dica: string | undefined,
): string | undefined {
  return invalido ? (mensagemInvalido ?? MENSAGEM_INVALIDO[unidade ?? "R$"]) : dica;
}
