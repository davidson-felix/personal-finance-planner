import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { copiarSegredo } from "@/lib/areaDeTransferencia";
import { avisarErro } from "@/lib/feedback";
import { useLimpezaAreaTransferencia } from "@/hooks/useLimpezaAreaTransferencia";

export interface ChaveDeRecuperacaoProps {
  chave: string;
  aoConcluir: () => void;
}

export function ChaveDeRecuperacao({ chave, aoConcluir }: ChaveDeRecuperacaoProps) {
  const copiandoRef = useRef(false);
  const [copiando, setCopiando] = useState(false);
  const janelaRef = useRef<HTMLDivElement>(null);
  const idTitulo = useId();
  const idAviso = useId();
  const { ativo: limpezaAtiva } = useLimpezaAreaTransferencia();

  // A janela aparece sobre a tela: o foco vai para ela, senão o Tab andaria pelo que está atrás da camada escura.
  useEffect(() => {
    janelaRef.current?.focus();
  }, []);

  async function aoCopiar() {
    if (copiandoRef.current || !chave) return;
    copiandoRef.current = true;
    setCopiando(true);
    try {
      const copiou = await copiarSegredo(chave);
      if (copiou) {
        toast.success(
          limpezaAtiva
            ? "Chave copiada. O app tenta limpar a área de transferência em 30 s. Cole no Bitwarden agora."
            : "Chave copiada. A área de transferência não será limpa.",
          { duration: 2000 },
        );
      } else {
        avisarErro("Não foi possível copiar. Selecione a chave e copie à mão.");
      }
    } finally {
      copiandoRef.current = false;
      setCopiando(false);
    }
  }

  return (
    <div
      ref={janelaRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={idTitulo}
      aria-describedby={idAviso}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          e.preventDefault();
          return;
        }
        if (e.key === "Tab") {
          const container = janelaRef.current;
          if (!container) return;
          const botoes = container.querySelectorAll<HTMLButtonElement>("button:not([disabled])");
          if (botoes.length === 0) return;
          const primeiro = botoes[0];
          const ultimo = botoes[botoes.length - 1];

          if (e.shiftKey) {
            if (document.activeElement === primeiro || document.activeElement === container) {
              e.preventDefault();
              ultimo.focus();
            }
          } else if (document.activeElement === ultimo) {
            e.preventDefault();
            primeiro.focus();
          }
        }
      }}
      className="flex w-full max-w-sm flex-col items-center gap-4 text-center"
    >
      <KeyRound className="size-8 text-fg-muted" aria-hidden="true" />
      <div>
        <h2 id={idTitulo} className="text-base font-semibold text-fg">
          Chave de recuperação
        </h2>
        <p id={idAviso} className="mt-1 text-xs text-warning">
          Guarde esta chave no Bitwarden. Ela não aparece de novo.
        </p>
      </div>

      <div className="w-full rounded border border-border bg-surface p-3 font-mono text-sm tracking-wider text-fg select-all">
        {chave}
      </div>

      <div className="flex w-full flex-col gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={aoCopiar}
          aria-busy={copiando || undefined}
          aria-disabled={copiando || undefined}
          className="w-full"
        >
          {copiando ? "Copiando…" : "Copiar chave"}
        </Button>
        <Button type="button" onClick={aoConcluir} className="w-full">
          Guardei a chave
        </Button>
      </div>
    </div>
  );
}
