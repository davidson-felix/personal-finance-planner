import { invoke } from "@tauri-apps/api/core";
import { CODIGOS_ERRO_PROTECAO, type CodigoErroProtecao, type ProtecaoErro } from "@/types/protecao";

/**
 * Wrapper fino sobre `invoke` — ponto único de contato com os comandos Rust,
 * para trocar/instrumentar depois sem tocar cada call site.
 */
export function invokeCommand<T>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T> {
  return invoke<T>(cmd, args);
}

const MENSAGEM_ARGUMENTO_INVALIDO = "Esse valor não é aceito. Revise o campo e tente de novo.";

function ehCodigoDeProtecao(valor: unknown): valor is CodigoErroProtecao {
  return typeof valor === "string" && (CODIGOS_ERRO_PROTECAO as readonly string[]).includes(valor);
}

/**
 * Comando da Proteção devolve `{ codigo, mensagem }`. Texto puro do Tauri (o corpo do pedido nem chegou a
 * desserializar, ex.: camada desconhecida) vira `ARGUMENTO_INVALIDO`, para a tela nunca mostrar texto técnico.
 */
export function comoErroDeProtecao(erro: unknown): ProtecaoErro {
  if (typeof erro === "object" && erro !== null) {
    const { codigo, mensagem } = erro as { codigo?: unknown; mensagem?: unknown };
    if (ehCodigoDeProtecao(codigo) && typeof mensagem === "string") return { codigo, mensagem };
  }
  return { codigo: "ARGUMENTO_INVALIDO", mensagem: MENSAGEM_ARGUMENTO_INVALIDO };
}

export async function invokeProtecao<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invokeCommand<T>(cmd, args);
  } catch (erro) {
    throw comoErroDeProtecao(erro);
  }
}
