const CHAVE_STORAGE = "protecao:ajuda-de-frase";

/**
 * Indica se a ajuda para criação de frase (geração e cópia com limpeza automática)
 * está ativa. Por padrão é ligada (true).
 */
export function ajudaDeFraseLigada(): boolean {
  try {
    const valor = localStorage.getItem(CHAVE_STORAGE);
    if (valor === null) return true;
    return valor !== "0" && valor !== "false";
  } catch {
    return true;
  }
}

/**
 * Grava a preferência de ajuda de frase no localStorage.
 * Qualquer falha (ex: restrições do storage) é silenciada.
 */
export function definirAjudaDeFrase(valor: boolean): void {
  try {
    localStorage.setItem(CHAVE_STORAGE, valor ? "1" : "0");
  } catch {
    // Silencia erros de gravação no storage
  }
}
