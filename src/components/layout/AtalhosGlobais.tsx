import { memo } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAtalhos } from "@/hooks/useAtalhos";
import { useAplicarPrivacidadeInicial } from "@/hooks/usePrivacidadeInicial";
import { escoposComAtalhos } from "@/lib/atalhos";

const ESCOPOS_ATALHOS = escoposComAtalhos();

/** Montado uma vez no AppShell: liga os atalhos globais e a privacidade inicial, e desenha a lista do «?». */
export const AtalhosGlobais = memo(function AtalhosGlobais() {
  const { ajudaAberta, definirAjuda } = useAtalhos();
  useAplicarPrivacidadeInicial();

  return (
    <Dialog open={ajudaAberta} onOpenChange={definirAjuda}>
      <DialogContent className="flex max-h-[85vh] flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>Atalhos</DialogTitle>
          <DialogDescription>Teclas que funcionam em qualquer tela. Esc fecha esta lista.</DialogDescription>
        </DialogHeader>
        <div
          tabIndex={0}
          className="flex min-h-0 flex-1 flex-col gap-3 overflow-x-clip overflow-y-auto fade-rolagem pr-1 outline-none focus-visible:outline-2 focus-visible:outline-focus"
        >
          {ESCOPOS_ATALHOS.map(({ escopo, atalhos }) => (
            <section key={escopo} aria-label={escopo}>
              <h3 className="mb-1 text-xs font-medium text-fg-muted">{escopo}</h3>
              <dl className="flex flex-col gap-1">
                {atalhos.map((atalho) => (
                  <div key={atalho.id} className="flex items-center justify-between gap-4">
                    <dt className="text-sm">{atalho.descricao}</dt>
                    <dd className="shrink-0">
                      <kbd className="whitespace-nowrap rounded-md border border-border bg-surface px-1.5 py-0.5 font-mono text-xs text-fg-muted">
                        {atalho.teclas}
                      </kbd>
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
});
