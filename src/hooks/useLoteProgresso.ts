import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";

export interface ProgressoLote {
  atual: number;
  total: number;
  arquivo: string;
}

/**
 * Assina `lote:progresso`, emitido por `executar_lote_com_progresso` (Rust)
 * a cada arquivo concluído de uma importação em lote — primeiro hook do
 * projeto a consumir o payload tipado de um evento (os precedentes,
 * `dados:atualizados`/`anotacoes:atualizadas`, só invalidam query num sinal
 * vazio). `ativo` liga/desliga a assinatura: fica ligada só durante uma
 * importação, e zera o progresso ao desligar.
 */
export function useLoteProgresso(ativo: boolean) {
  const [progresso, setProgresso] = useState<ProgressoLote | null>(null);

  useEffect(() => {
    if (!ativo) {
      setProgresso(null);
      return undefined;
    }
    const unlisten = listen<ProgressoLote>("lote:progresso", (evento) => {
      setProgresso(evento.payload);
    }).catch(() => null);
    return () => {
      void unlisten.then((parar) => parar?.()).catch(() => {});
    };
  }, [ativo]);

  return progresso;
}
