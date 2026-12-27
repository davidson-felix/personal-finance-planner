/**
 * Tradução de mensagens técnicas do backend (Rust / sqlx / I/O) para frases simples.
 * Decisão da varredura de 05/11 (B-EX-8).
 */
export function mensagemErroExtrato(erro: unknown): string {
  const texto = (
    erro instanceof Error
      ? erro.message
      : typeof erro === "string"
        ? erro
        : String(erro ?? "")
  ).toLowerCase();

  if (texto.includes("database is locked") || texto.includes("busy")) {
    return "O banco está ocupado. Tente de novo em alguns segundos.";
  }
  if (texto.includes("número de faixas excede") || texto.includes("limite máximo de 8")) {
    return "Você pode adicionar no máximo 8 faixas de pagamento.";
  }
  if (texto.includes("valor de faixa fora dos limites")) {
    return "O valor de uma das faixas está fora do limite aceito.";
  }
  if (texto.includes("data de faixa inválida")) {
    return "A data de uma das faixas é inválida. Use uma data que exista no calendário.";
  }
  if (texto.includes("observação excede 2000")) {
    return "A observação pode ter no máximo 2000 caracteres.";
  }
  if (texto.includes("previsto_centavos fora dos limites")) {
    return "Valor previsto fora do limite aceito.";
  }
  if (texto.includes("vencimento inválido")) {
    return "A data de vencimento é inválida. Use uma data que exista no calendário.";
  }
  if (texto.includes("valor_centavos fora dos limites")) {
    return "Valor fora do limite aceito.";
  }
  if (texto.includes("descoberta de pastas falhou")) {
    return "Não foi possível ler as pastas de contas.";
  }
  return "Algo deu errado. Tente de novo.";
}
