import { useEffect } from "react";
import { atalhoPorId, casaAtalho, temDialogoAberto } from "@/lib/atalhos";
import type { NavegacaoMes } from "./useNavegacaoMes";

interface Opcoes {
  ano: string | undefined;
  anos: string[];
  /** Só a sub-aba Contracheque ouve Alt+← e Alt+→; Renda e Anotações ouvem a mesma tecla na vez delas. */
  ativo: boolean;
  selecionarAno: NavegacaoMes["selecionarAno"];
}

/** Alt+← / Alt+→ andam pela lista de anos do Contracheque, no mesmo passo das setas do `SeletorPeriodo`. */
export function useAnoDoContracheque({ ano, anos, ativo, selecionarAno }: Opcoes): void {
  const anterior = ano ? anos.filter((a) => a < ano).sort().reverse()[0] : undefined;
  const seguinte = ano ? anos.filter((a) => a > ano).sort()[0] : undefined;

  useEffect(() => {
    if (!ativo) return;
    const aoApertar = (evento: KeyboardEvent) => {
      const paraTras = casaAtalho(evento, atalhoPorId("contracheque-ano-anterior").teclas);
      const paraFrente = casaAtalho(evento, atalhoPorId("contracheque-ano-seguinte").teclas);
      if (!paraTras && !paraFrente) return;
      // No WebView2 Alt+← é «voltar»: segura até na ponta e com diálogo aberto, senão o roteador por hash troca de rota.
      evento.preventDefault();
      if (temDialogoAberto()) return;
      const destino = paraTras ? anterior : seguinte;
      if (destino) selecionarAno(destino);
    };
    window.addEventListener("keydown", aoApertar);
    return () => window.removeEventListener("keydown", aoApertar);
  }, [ativo, anterior, seguinte, selecionarAno]);
}
