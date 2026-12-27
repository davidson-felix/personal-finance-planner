/**
 * Texto de erro para a tela: aceita string, instância de Error e objeto com campo mensagem.
 */
export function mensagemDeErro(erro: unknown): string {
  if (erro instanceof Error) {
    return erro.message;
  }
  if (
    typeof erro === "object" &&
    erro !== null &&
    "mensagem" in erro &&
    typeof (erro as { mensagem: unknown }).mensagem === "string"
  ) {
    return (erro as { mensagem: string }).mensagem;
  }
  return String(erro);
}

