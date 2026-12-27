import { normalizarTexto } from "./normalizar";

function extrairTexto(erro: unknown): string {
  if (erro instanceof Error) return erro.message;
  if (typeof erro === "string") return erro;
  if (typeof erro === "object" && erro !== null) {
    const obj = erro as { mensagem?: unknown; erro?: unknown };
    if (typeof obj.mensagem === "string" && obj.mensagem !== "") return obj.mensagem;
    if (typeof obj.erro === "string" && obj.erro !== "") return obj.erro;
  }
  return String(erro ?? "");
}

/**
 * Tradução de erros do backend e banco da aba Orçamentos para linguagem simples.
 * Erros inesperados ou crus do SQLite caem na frase padrão do chamador e logam no console.
 */
export function mensagemErroOrcamento(erro: unknown, fraseChamador?: string): string {
  const cru = extrairTexto(erro);
  const limpo = normalizarTexto(cru);

  if (limpo.includes("valor invalido")) {
    return "Digite um valor maior que zero.";
  }
  if (limpo.includes("valor negativo")) {
    return "Não é possível salvar valor negativo. Digite um valor maior que zero.";
  }
  if (limpo.includes("valor acima do limite")) {
    return "Valor acima do limite permitido. Confira os dígitos.";
  }
  if (limpo.includes("categoria ausente")) {
    return "Escolha uma categoria antes de salvar.";
  }
  if (limpo.includes("categoria longa demais")) {
    return "Nome da categoria longo demais.";
  }
  if (limpo.includes("categoria com caractere invalido") || limpo.includes("categoria invalida")) {
    return "Categoria inválida.";
  }
  if (limpo.includes("descricao invalida")) {
    return "Digite uma descrição de até 80 letras.";
  }
  if (limpo.includes("comprovante ja registrado")) {
    return "Esse comprovante já está na lista.";
  }

  console.error(erro);

  const aparada = fraseChamador?.trim();
  const base = aparada ? aparada : "Não foi possível salvar.";
  const pontuada = base.endsWith(".") ? base : `${base}.`;
  return `${pontuada} Tente de novo.`;
}
