import { memo, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Square } from "lucide-react";
import { useSnapMaximizar } from "@/hooks/useSnapMaximizar";

/** Maximizar/Restaurar. O estado "maximizada" e o hover moram aqui: mudar um deles re-renderiza só este botão. */
export const BotaoMaximizar = memo(function BotaoMaximizar({ aoAlternar }: { aoAlternar: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [maximizada, setMaximizada] = useState(false);
  const { sobre, pressionado } = useSnapMaximizar(ref, aoAlternar);

  useEffect(() => {
    const janela = getCurrentWindow();
    let ativo = true;
    let seq = 0;
    let desligar: (() => void) | undefined;
    const ler = () => {
      const chamada = ++seq;
      void janela
        .isMaximized()
        .catch(() => null)
        .then((m) => {
          if (ativo && chamada === seq && m !== null) setMaximizada(m);
        })
        .catch(() => {}); // igual ao atual: React ignora o set
    };
    ler();
    void janela
      .onResized(ler)
      .catch(() => null)
      .then((fn) => {
        if (ativo) desligar = fn ?? undefined;
        else fn?.();
      })
      .catch(() => {});
    return () => {
      ativo = false;
      desligar?.();
    };
  }, []);

  return (
    <button
      ref={ref}
      type="button"
      aria-label={maximizada ? "Restaurar" : "Maximizar"}
      onClick={aoAlternar}
      data-sobre={sobre || undefined}
      data-pressionado={pressionado || undefined}
      className="flex h-9 w-11 items-center justify-center text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg active:bg-border-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus data-[sobre]:bg-surface-hover data-[sobre]:text-fg data-[pressionado]:bg-border-hover"
    >
      {maximizada ? <Copy className="size-3 -scale-x-100" /> : <Square className="size-3" />}
    </button>
  );
});
