import { memo, useMemo, useState } from "react";
import { LinkFonte } from "@/components/AuditoriaFonte";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { useHoje } from "@/hooks/useHoje";
import { useFrasePreferencia, useFrasePreferenciaDefinir } from "@/hooks/useTicker";
import { linkBuscaTrecho, sortearFraseInvestidor, type FraseInvestidor } from "@/lib/frasesInvestidor";

/** Auditoria da frase: obra, o trecho como está no original, links oficiais e ocultar. */
function AuditoriaFrase({
  frase,
  aoOcultar,
  ocultando,
}: {
  frase: FraseInvestidor;
  aoOcultar: () => void;
  ocultando: boolean;
}) {
  return (
    <>
      <div>
        <PopoverTitle className="font-normal text-fg">{frase.fonte}</PopoverTitle>
        <p className="text-xs text-fg-muted">
          {frase.autor} · {frase.ano}
        </p>
      </div>
      <blockquote lang="en" className="border-l-2 border-hairline-strong pl-3 text-xs text-fg">
        {frase.original}
      </blockquote>
      <p className="text-xs text-fg-muted">A frase do dia é tradução livre deste trecho.</p>
      <div className="flex flex-col gap-1">
        {frase.url && <LinkFonte href={frase.url}>Abrir a fonte</LinkFonte>}
        <LinkFonte href={linkBuscaTrecho(frase.original)}>Buscar o trecho no Google Livros</LinkFonte>
      </div>
      <div className="border-t border-hairline pt-2.5">
        <button
          type="button"
          onClick={aoOcultar}
          aria-disabled={ocultando || undefined}
          className="inline-flex h-7 items-center rounded px-2 text-rotulo text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
        >
          Ocultar da tela
        </button>
      </div>
    </>
  );
}

/**
 * F5 · "Frase do Investidor do Dia" centralizada na Visão Geral.
 * Clicar na frase abre a auditoria; "Ocultar" na linha abaixo ou na auditoria
 * grava `frase_visivel = false` via `useFrasePreferenciaDefinir`.
 */
export const FraseDoDiaBanner = memo(function FraseDoDiaBanner() {
  const hoje = useHoje();
  const frase = useMemo(() => sortearFraseInvestidor(hoje), [hoje]);
  const { data: visivel } = useFrasePreferencia();
  const definir = useFrasePreferenciaDefinir();
  const travar = useTravaDeEnvio();
  const [auditoriaAberta, setAuditoriaAberta] = useState(false);

  if (!frase || visivel !== true) return null;

  function ocultarFrase() {
    if (definir.isPending) return;
    setAuditoriaAberta(false);
    travar((liberar) => {
      definir.mutate(false, { onSettled: liberar });
    });
  }

  return (
    <section
      data-nao-essencial
      aria-label="Frase do Investidor"
      className="mx-auto mt-4.5 flex max-w-xl flex-col items-center gap-1 px-6 text-center"
    >
      <Popover open={auditoriaAberta} onOpenChange={setAuditoriaAberta}>
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label={`Ver a fonte da frase do dia: “${frase.texto}”`}
              title="Ver a fonte desta frase"
              className="rounded-sm text-center text-destaque leading-relaxed text-[#dde3ec] transition-colors outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-focus"
            >
              “{frase.texto}”
            </button>
          }
        />
        <PopoverContent
          side="bottom"
          align="center"
          className="w-96 max-w-full border border-hairline-strong bg-bg-window p-4 text-left"
        >
          <AuditoriaFrase
            frase={frase}
            aoOcultar={ocultarFrase}
            ocultando={definir.isPending}
          />
        </PopoverContent>
      </Popover>
      <p className="text-rotulo text-fg-muted">
        {frase.autor} · {frase.fonte}, {frase.ano} ·{" "}
        <button
          type="button"
          onClick={ocultarFrase}
          aria-disabled={definir.isPending || undefined}
          className="underline decoration-hairline-strong underline-offset-4 transition-colors hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
        >
          Ocultar
        </button>
      </p>
    </section>
  );
});
