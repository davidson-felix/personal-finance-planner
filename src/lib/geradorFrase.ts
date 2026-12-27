const ALFABETO = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/**
 * Gera frase para backup cifrado: 24 símbolos do alfabeto Crockford-like (sem 0/1/I/O)
 * divididos em 6 grupos de 4 caracteres separados por hífen (total de 29 caracteres).
 */
export function gerarFrase(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const chars: string[] = [];
  for (let i = 0; i < 24; i++) {
    chars.push(ALFABETO[bytes[i] & 31]);
  }
  const grupos: string[] = [];
  for (let i = 0; i < 24; i += 4) {
    grupos.push(chars.slice(i, i + 4).join(""));
  }
  return grupos.join("-");
}
