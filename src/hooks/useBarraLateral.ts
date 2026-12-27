import { useCallback, useEffect, useRef, useState } from "react";
import { atalhoPorId, casaAtalho, temDialogoAberto } from "@/lib/atalhos";

function lerPreferencia(): boolean {
  try {
    return localStorage.getItem("barraLateralTravada") === "1";
  } catch {
    return false;
  }
}

function gravarPreferencia(travada: boolean): void {
  try {
    localStorage.setItem("barraLateralTravada", travada ? "1" : "0");
  } catch {
    // ignora falha de storage para manter o estado em memória válido
  }
}

export function useBarraLateral() {
  const [travada, setTravada] = useState<boolean>(lerPreferencia);
  const valorGravado = useRef(travada);

  useEffect(() => {
    if (valorGravado.current !== travada) {
      valorGravado.current = travada;
      gravarPreferencia(travada);
    }
  }, [travada]);

  const alternar = useCallback(() => {
    setTravada((anterior) => !anterior);
  }, []);

  useEffect(() => {
    function aoTeclar(evento: KeyboardEvent) {
      if (evento.defaultPrevented || evento.repeat || evento.isComposing || evento.keyCode === 229) return;
      if (!casaAtalho(evento, atalhoPorId("barra-lateral").teclas)) return;
      if (temDialogoAberto()) return;
      evento.preventDefault();
      alternar();
    }
    window.addEventListener("keydown", aoTeclar);
    return () => window.removeEventListener("keydown", aoTeclar);
  }, [alternar]);

  return { travada, alternar };
}
