let sequencia = 0;

/** Id único e reproduzível para dados de teste: uma falha repete com o mesmo id na mesma ordem. */
export function idDeTeste(prefixo: string): string {
  sequencia += 1;
  return `${prefixo}-${sequencia}`;
}
