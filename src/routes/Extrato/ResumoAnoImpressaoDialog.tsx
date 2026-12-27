import { useMemo, useRef, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useDevolverFoco } from "@/hooks/useDevolverFoco";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import { mediaMensalCentavos } from "@/lib/contas";
import { formatCentavos, MESES_LABEL } from "@/lib/format";
import type { TotalMes } from "@/types/domain";
import { categoriasDoAno, textoDaParte } from "./categoriasDoAno";

/**
 * Prévia de impressão do ano — o mesmo `scan_year_total` que a Visão do Ano já
 * carregou, sem chamada nova. Mesmo molde do relatório do mês: `.print-area`
 * é o que sai no papel, o foco abre em «Imprimir».
 */
export function ResumoAnoImpressaoDialog({
  ano,
  dados,
  open,
  onOpenChange,
  retornoFoco,
}: {
  ano: string;
  dados: Record<string, TotalMes> | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Para onde o foco volta se a origem (item do menu) já sumiu. */
  retornoFoco?: RefObject<HTMLElement | null>;
}) {
  usePrivacidade();
  useDevolverFoco(retornoFoco);
  const imprimirRef = useRef<HTMLButtonElement>(null);
  const porCategoria = useMemo(() => categoriasDoAno(dados), [dados]);
  const media = mediaMensalCentavos(dados);
  // Na ordem do calendário e só os meses com conta, como a média.
  const meses = Object.keys(MESES_LABEL).flatMap((mes) => {
    const t = dados?.[mes];
    return t && t.contas > 0 ? [{ mes, ...t }] : [];
  });
  const contasNoAno = meses.reduce((soma, m) => soma + m.contas, 0);
  const semValorNoAno = meses.reduce((soma, m) => soma + m.pendentes, 0);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl" initialFocus={imprimirRef}>
        <DialogHeader>
          <DialogTitle>Imprimir — {ano}</DialogTitle>
        </DialogHeader>

        <div tabIndex={0} role="region" aria-label="Prévia de impressão" className="print-area max-h-[60vh] overflow-y-auto overflow-x-clip">
          <div className="mb-4">
            <h2 className="text-base font-semibold text-fg">Resumo de {ano}</h2>
            <p className="text-xs text-fg-muted">Emitido em {new Date().toLocaleDateString("pt-BR")}</p>
          </div>

          {porCategoria.categorias.length === 0 ? (
            <p className="text-sm text-fg-muted">Nenhuma conta com valor neste ano.</p>
          ) : (
            <>
              <p className="text-sm text-fg">
                Gasto no ano: <span className="font-mono tabular-nums">{formatCentavos(porCategoria.total)}</span>
              </p>
              <p className="mb-4 text-sm text-fg-muted">
                Média por mês: <span className="font-mono tabular-nums">{media != null ? formatCentavos(media) : "—"}</span>
              </p>

              <table aria-label="Gasto por categoria" className="mb-6 w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-fg-muted">
                    <th scope="col" className="py-2 pr-3 font-medium">Categoria</th>
                    <th scope="col" className="py-2 pr-3 text-right font-medium">Total</th>
                    <th scope="col" className="py-2 pr-3 text-right font-medium">%</th>
                    <th scope="col" className="py-2 text-right font-medium">Média/mês</th>
                  </tr>
                </thead>
                <tbody>
                  {porCategoria.categorias.map((c) => (
                    <tr key={c.chave} className="border-b border-border/50">
                      <td className="py-2 pr-3 text-fg">{c.rotulo}</td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums text-fg">{formatCentavos(c.total)}</td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums text-fg-muted">{textoDaParte(c.parte)}</td>
                      <td className="py-2 text-right font-mono tabular-nums text-fg-muted">
                        {c.mediaMensal != null ? formatCentavos(c.mediaMensal) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <table aria-label="Gasto por mês" className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-fg-muted">
                    <th scope="col" className="py-2 pr-3 font-medium">Mês</th>
                    <th scope="col" className="py-2 pr-3 text-right font-medium">Total</th>
                    <th scope="col" className="py-2 pr-3 text-right font-medium">Contas</th>
                    <th scope="col" className="py-2 text-right font-medium">Sem valor</th>
                  </tr>
                </thead>
                <tbody>
                  {meses.map((m) => (
                    <tr key={m.mes} className="border-b border-border/50">
                      <td className="py-2 pr-3 text-fg">{MESES_LABEL[m.mes]}</td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums text-fg">{formatCentavos(m.total)}</td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums text-fg-muted">{m.contas}</td>
                      <td className="py-2 text-right font-mono tabular-nums text-fg-muted">{m.pendentes || "—"}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-border font-medium">
                    <td className="py-2 pr-3 text-fg">Total</td>
                    <td className="py-2 pr-3 text-right font-mono tabular-nums text-fg">
                      {formatCentavos(porCategoria.total)}
                    </td>
                    <td className="py-2 pr-3 text-right font-mono tabular-nums text-fg">{contasNoAno}</td>
                    <td className="py-2 text-right font-mono tabular-nums text-fg">{semValorNoAno || "—"}</td>
                  </tr>
                </tfoot>
              </table>
            </>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Fechar
          </Button>
          <Button ref={imprimirRef} onClick={() => window.print()}>
            Imprimir
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
