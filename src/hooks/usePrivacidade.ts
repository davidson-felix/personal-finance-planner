import { useSyncExternalStore } from "react";
import { assinarPrivacidade, estaOculto } from "@/lib/privacidade";

/** Re-renderiza quem chama quando a privacidade muda; a máscara em si vem dos formatadores. Devolve «oculto agora». */
export function usePrivacidade(): boolean {
  return useSyncExternalStore(assinarPrivacidade, estaOculto, estaOculto);
}
