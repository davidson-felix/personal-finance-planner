import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useSegurancaRead } from "@/hooks/useSeguranca";
import { atalhoPorId, casaAtalho, temDialogoAberto } from "@/lib/atalhos";
import { alternarOculto } from "@/lib/privacidade";
import { marcarBloqueado } from "@/lib/trava";

function emCampoDeTexto(alvo: EventTarget | null): boolean {
  if (!(alvo instanceof HTMLElement)) return false;
  return alvo.isContentEditable || alvo instanceof HTMLInputElement || alvo instanceof HTMLTextAreaElement || alvo instanceof HTMLSelectElement;
}

/**
 * Um único `keydown` na janela para os atalhos do registro. `preventDefault` só no que casa.
 * Devolve o estado do diálogo «?» para o `AtalhosGlobais` desenhar.
 */
export function useAtalhos() {
  const navigate = useNavigate();
  const { data: seguranca } = useSegurancaRead();
  const [ajudaAberta, setAjudaAberta] = useState(false);
  const pinAtivo = seguranca?.ativo === true;

  useEffect(() => {
    function aoTeclar(evento: KeyboardEvent) {
      if (evento.defaultPrevented || evento.repeat || evento.isComposing || evento.keyCode === 229) return;
      if (casaAtalho(evento, atalhoPorId("privacidade").teclas)) {
        evento.preventDefault();
        alternarOculto();
      } else if (casaAtalho(evento, atalhoPorId("travar").teclas)) {
        if (!pinAtivo) return;
        evento.preventDefault();
        marcarBloqueado();
        navigate("/bloqueio", { replace: true });
      } else if (casaAtalho(evento, atalhoPorId("ajuda").teclas)) {
        if (emCampoDeTexto(evento.target) || temDialogoAberto()) return;
        evento.preventDefault();
        setAjudaAberta(true);
      }
    }
    window.addEventListener("keydown", aoTeclar);
    return () => window.removeEventListener("keydown", aoTeclar);
  }, [navigate, pinAtivo]);

  const definirAjuda = useCallback((aberta: boolean) => setAjudaAberta(aberta), []);
  return { ajudaAberta, definirAjuda };
}
