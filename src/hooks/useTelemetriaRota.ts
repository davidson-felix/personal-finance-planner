import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { enviarAmostraRota, montarAmostraRota, quandoOcioso } from "@/lib/apm";

/**
 * Espera a rota assentar (chunk lazy + primeira leva de dados) antes de medir;
 * sem isso a primeira visita seria medida ainda no fallback e toda revisita
 * pareceria "retenção".
 */
export const ASSENTAMENTO_ROTA_MS = 1500;

/** Amostra a memória (JS + processos) a cada rota em que o usuário assenta. */
export function useTelemetriaRota(): void {
  const { pathname } = useLocation();

  useEffect(() => {
    let cancelarOcioso = () => {};
    const espera = setTimeout(() => {
      cancelarOcioso = quandoOcioso(() => void enviarAmostraRota(montarAmostraRota(pathname)));
    }, ASSENTAMENTO_ROTA_MS);
    return () => {
      clearTimeout(espera);
      cancelarOcioso();
    };
  }, [pathname]);
}
