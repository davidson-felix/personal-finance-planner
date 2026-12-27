import { invoke } from "@tauri-apps/api/core";

/**
 * Copia um segredo para a área de transferência usando o Rust (fora do histórico do Windows e com limpeza em 30 s).
 * Devolve `true` em caso de sucesso e `false` se o Rust recusar ou o invoke falhar, sem lançar e sem repetir o texto.
 */
export async function copiarSegredo(texto: string): Promise<boolean> {
  try {
    await invoke("area_transferencia_copiar_segredo", { texto });
    return true;
  } catch {
    return false;
  }
}

