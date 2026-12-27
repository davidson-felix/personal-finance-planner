import { useRef, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useDevolverFoco } from "@/hooks/useDevolverFoco";
import { estaPaga, resumirMes, situacaoVencimento, valorExibido } from "@/lib/contas";
import { formatCentavos, formatVencimento, MESES_LABEL } from "@/lib/format";
import type { ContaSaida } from "@/types/domain";
import { usePrivacidade } from "@/hooks/usePrivacidade";

/**
 * Prévia de impressão do mês — mesmos dados que `useScanMonth` já trouxe
 * pro Extrato, sem chamada nova ao backend. `.print-area` (ver
 * `src/styles/print.css`) é a única coisa visível quando `window.print()`
 * dispara; o resto do app (sidebar, título, botões) some via `@media print`.
 * O foco abre em "Imprimir": Enter imprime, Esc fecha.
 */
export function RelatorioImpressaoDialog({
  ano,
  mes,
  contas,
  open,
  onOpenChange,
  hoje,
  retornoFoco,
}: {
  ano: string;
  mes: string;
  contas: ContaSaida[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  hoje: Date;
  /** Para onde o foco volta se a origem (item do menu) já sumiu. */
  retornoFoco?: RefObject<HTMLElement | null>;
}) {
  usePrivacidade();
  useDevolverFoco(retornoFoco);
  const resumo = resumirMes(contas, hoje);
  const imprimirRef = useRef<HTMLButtonElement>(null);

  function rotuloStatus(conta: ContaSaida): string {
    if (conta.origem === "anulada") {
      return "Cancelada";
    }
    const paga = estaPaga(conta);
    const sit = situacaoVencimento(conta.vencimento, paga, hoje);
    switch (sit) {
      case "paga":
        return "Pago";
      case "vencida":
        return "Vencida";
      case "em-breve":
        return "Em breve";
      case "a-vencer":
      default:
        return "Pendente";
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl" initialFocus={imprimirRef}>
        <DialogHeader>
          <DialogTitle>
            Imprimir — {MESES_LABEL[mes] ?? mes}/{ano}
          </DialogTitle>
        </DialogHeader>

        <div tabIndex={0} role="region" aria-label="Prévia de impressão" className="print-area max-h-[60vh] overflow-y-auto overflow-x-clip">
          <div className="mb-4">
            <h2 className="text-base font-semibold text-fg">
              Contas de {MESES_LABEL[mes] ?? mes}/{ano}
            </h2>
            <p className="text-xs text-fg-muted">
              Emitido em {new Date().toLocaleDateString("pt-BR")}
            </p>
          </div>
          <table aria-label="Contas do mês" className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-border text-left text-fg-muted">
                <th scope="col" className="py-2 pr-3 font-medium">Entidade</th>
                <th scope="col" className="py-2 pr-3 font-medium">Categoria</th>
                <th scope="col" className="py-2 pr-3 font-medium">Vencimento</th>
                <th scope="col" className="py-2 pr-3 text-right font-medium">Valor</th>
                <th scope="col" className="py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {contas.map((conta) => {
                const valor = valorExibido(conta, hoje);
                return (
                <tr key={conta.id} className="border-b border-border/50">
                  <td className="py-2 pr-3 text-fg">{conta.entidadeNome}</td>
                  <td className="py-2 pr-3 text-fg-muted">{conta.categoria || "—"}</td>
                  <td className="py-2 pr-3 text-fg-muted">
                    {conta.vencimento ? formatVencimento(conta.vencimento) : "—"}
                  </td>
                  <td className="py-2 pr-3 text-right font-mono tabular-nums text-fg">
                    {valor != null ? formatCentavos(valor) : "—"}
                  </td>
                  <td className="py-2 text-fg-muted">{rotuloStatus(conta)}</td>
                </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="border-t border-border font-medium">
                <td colSpan={3} className="py-2 pr-3 text-right text-fg-muted">
                  Total
                </td>
                <td className="py-2 pr-3 text-right font-mono tabular-nums text-fg">
                  {formatCentavos(resumo.total)}
                </td>
                <td></td>
              </tr>
              <tr className="text-fg-muted">
                <td colSpan={3} className="py-1 pr-3 text-right">
                  Pago
                </td>
                <td className="py-1 pr-3 text-right font-mono tabular-nums text-fg">
                  {formatCentavos(resumo.pago)}
                </td>
                <td></td>
              </tr>
              <tr className="text-fg-muted">
                <td colSpan={3} className="py-1 pr-3 text-right">
                  A pagar
                </td>
                <td className="py-1 pr-3 text-right font-mono tabular-nums text-fg">
                  {formatCentavos(resumo.aPagar)}
                </td>
                <td></td>
              </tr>
            </tfoot>
          </table>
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
