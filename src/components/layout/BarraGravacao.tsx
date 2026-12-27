import { useIsMutating } from "@tanstack/react-query";

/**
 * Microbarra de 2px no topo enquanto houver alguma gravação em andamento.
 * `useIsMutating` muda já no `mutate`, então a barra aparece no frame
 * seguinte ao clique ou atalho. Decorativa (`aria-hidden`): quem anuncia o
 * resultado é o toast, numa região `aria-live`.
 */
export function BarraGravacao() {
  const gravando = useIsMutating() > 0;
  if (!gravando) return null;

  return (
    <div
      aria-hidden="true"
      data-testid="barra-gravacao"
      className="pointer-events-none fixed inset-x-0 top-0 z-[60] h-[2px] overflow-hidden"
    >
      <div className="barra-gravacao h-full bg-cta" />
    </div>
  );
}
