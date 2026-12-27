/** Remove diacríticos (NFD), converte para minúsculas e apara espaços nas pontas para comparação tolerante. */
export function normalizarTexto(texto: string | undefined | null): string {
  return String(texto ?? "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
}
