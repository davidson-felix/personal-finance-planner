/** Texto que ocupa o lugar de dinheiro, quantidade e cotação com a privacidade ligada. */
export const MASCARA_OCULTA = "••••";

// «Oculto agora» é estado da sessão (P6 R5): nasce falso e só a opção «abrir sempre escondido» o liga na partida.
let oculto = false;
const ouvintes = new Set<() => void>();

export function estaOculto(): boolean {
  return oculto;
}

export function definirOculto(valor: boolean): void {
  if (oculto === valor) return;
  oculto = valor;
  for (const avisar of ouvintes) avisar();
}

export function comecarOcultoAteLer(): void {
  definirOculto(true);
}

export function alternarOculto(): void {
  definirOculto(!oculto);
}

/** Contrato do `useSyncExternalStore`: devolve a função que cancela a assinatura. */
export function assinarPrivacidade(aviso: () => void): () => void {
  ouvintes.add(aviso);
  return () => {
    ouvintes.delete(aviso);
  };
}
