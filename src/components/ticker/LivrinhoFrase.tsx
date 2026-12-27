import { BookOpen } from "lucide-react";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { useFrasePreferencia, useFrasePreferenciaDefinir } from "@/hooks/useTicker";
import { cn } from "@/lib/utils";

/** Botão livrinho que liga e desliga a exibição da Frase do Investidor. */
export function LivrinhoFrase() {
  const { data: visivel } = useFrasePreferencia();
  const definir = useFrasePreferenciaDefinir();
  const travar = useTravaDeEnvio();
  const carregando = visivel === undefined;
  const indisponivel = carregando || definir.isPending;

  function alternar() {
    if (indisponivel) return;
    travar((liberar) => {
      definir.mutate(!visivel, { onSettled: liberar });
    });
  }

  return (
    <button
      type="button"
      aria-label="Frase do Investidor"
      title="Frase do Investidor"
      aria-pressed={visivel === true}
      aria-disabled={indisponivel || undefined}
      onClick={alternar}
      className={cn(
        "inline-flex size-7.5 shrink-0 items-center justify-center rounded-md border transition-colors hover:bg-surface-hover hover:border-hairline-strong hover:text-fg focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none",
        visivel === true
          ? "border-esmeralda-border text-positive"
          : "border-hairline text-fg-muted",
      )}
    >
      <BookOpen aria-hidden="true" className="size-4" />
    </button>
  );
}
